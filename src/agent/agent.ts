import { runAgent, tool, InMemoryTraceSink, type JsonObject, type TraceEvent, type TraceSink } from "@future-agi/omega-core";

const json = (o: object): JsonObject => JSON.parse(JSON.stringify(o)) as JsonObject;
import { functionModel, toolOutputs } from "@future-agi/omega-core/testing";
import { trace as otel, type Span, context as otelContext } from "@opentelemetry/api";
import type { LLM } from "../llm/client.ts";
import type { CandidateInput, JobAnalysis, ScreeningResult } from "../types.ts";
import { screenCandidate } from "../pipeline/screen.ts";
import { guardPrompt } from "../pipeline/guard.ts";
import { DRAFT_SYSTEM, draftUser } from "../prompts.ts";
import type { ApprovalQueue } from "./approvals.ts";
import { cvFingerprint, type Store } from "../store.ts";

export interface Draft {
  kind: string;
  subject: string;
  body: string;
}

export interface RunEvent {
  at: string;
  kind: string;
  text: string;
}

/** The agent's working memory for one run, also what the UI renders. */
export interface RunState {
  id: string;
  createdAt: string;
  status: "analysing" | "screening" | "awaiting_approval" | "done" | "error";
  provider: string;
  agentModel: string;
  job?: JobAnalysis;
  candidates: { id: string; label: string }[];
  results: Record<string, ScreeningResult>;
  drafts: Record<string, Draft>;
  delivery: Record<string, { status: "sent" | "denied"; by: string; reason: string }>;
  notes: Record<string, string[]>;
  overrides: Record<string, { outcome: string; note: string; by: string; at: string }>;
  events: RunEvent[];
  summary?: string;
  error?: string;
}

export const AGENT_INSTRUCTIONS = `You are Parakh, a recruiter's screening copilot. Candidates are known to you only by anonymous IDs.
Work in this order:
1. Call list_candidates.
2. Call screen_candidate for EVERY candidate. Never judge a CV yourself: the tool's outcome and score are final and come from verified evidence.
3. For every screened candidate call draft_message, then send_message. send_message needs the recruiter's approval; if it is denied, do not retry.
4. Call record_note for any candidate whose result has flags (injection_attempt, ungrounded_evidence, verifier_disagreed, model_output_invalid) so the recruiter checks them by hand.
5. Finish with a short plain summary: counts per outcome, which messages were sent or denied, and what needs a human look. Use only facts from tool results.`;

function points(result: ScreeningResult, job: JobAnalysis): string[] {
  const req = new Map(job.requirements.map((r) => [r.id, r]));
  const d = result.decision;
  if (d.outcome === "needs_clarification") return d.questions;
  if (d.outcome === "reject") return d.reasonCodes.map((c) => `The role requires: ${req.get(c.split(":")[1])?.text ?? c}`);
  return result.verdicts
    .filter((v) => v.status === "met" && req.get(v.requirementId)?.importance === "required")
    .slice(0, 3)
    .map((v) => req.get(v.requirementId)!.text);
}

export function createTools(ctx: {
  llm: LLM;
  run: RunState;
  inputs: Map<string, CandidateInput>;
  store: Store;
  log: (kind: string, text: string) => void;
}) {
  const { llm, run, inputs, store, log } = ctx;
  const job = () => {
    if (!run.job) throw new Error("Job description has not been analysed");
    return run.job;
  };

  const listCandidates = tool({
    name: "list_candidates",
    description: "List the anonymous IDs of the candidates in this screening run.",
    inputSchema: {},
    annotations: { readOnly: true, risk: "low" },
    execute: () => ({ candidates: run.candidates.map((c) => c.id) })
  });

  const screen = tool({
    name: "screen_candidate",
    description:
      "Screen one candidate against the job: identity-blind redaction, evidence per requirement with verified CV quotes, a second check on rejections, and a code-computed outcome and score.",
    inputSchema: { candidate_id: "string" },
    annotations: { readOnly: true, risk: "low" },
    execute: async ({ candidate_id }: { candidate_id: string }): Promise<JsonObject> => {
      const input = inputs.get(candidate_id);
      if (!input) return json({ error: `Unknown candidate ${candidate_id}` });
      const result = run.results[candidate_id] ?? (await screenCandidate(llm, job(), input));
      run.results[candidate_id] = result;
      const prior = store.overridesFor(cvFingerprint(result.redaction.redactedText)).map((o) => o.detail);
      log("screen", `${candidate_id}: ${result.decision.outcome} (score ${result.decision.score})${result.flags.length ? ` flags: ${result.flags.join(", ")}` : ""}`);
      return json({
        candidate_id,
        outcome: result.decision.outcome,
        score: result.decision.score,
        reasons: points(result, job()),
        flags: result.flags,
        ...(prior.length ? { earlier_recruiter_overrides: prior } : {})
      });
    }
  });

  const draft = tool({
    name: "draft_message",
    description: "Draft the email to a screened candidate from their verified result. Does not send anything.",
    inputSchema: { candidate_id: "string" },
    annotations: { readOnly: true, risk: "low" },
    execute: async ({ candidate_id }: { candidate_id: string }): Promise<JsonObject> => {
      const result = run.results[candidate_id];
      if (!result) return json({ error: "Screen the candidate first." });
      const role = job().jd.split(/\r?\n/).find((l) => l.trim())?.trim().slice(0, 80) ?? "the role";
      const pts = points(result, job());
      const user = draftUser(result.decision.outcome, role, pts);
      guardPrompt(user, []);
      const out = (await llm.completeJson({
        task: "draft_message",
        system: DRAFT_SYSTEM,
        user,
        input: { kind: result.decision.outcome, role, points: pts }
      })) as { subject?: string; body?: string };
      const d: Draft = { kind: result.decision.outcome, subject: String(out?.subject ?? `Your application: ${role}`), body: String(out?.body ?? "") };
      run.drafts[candidate_id] = d;
      log("draft", `${candidate_id}: drafted "${d.subject}"`);
      return json({ candidate_id, subject: d.subject, body: d.body });
    }
  });

  const send = tool({
    name: "send_message",
    description: "Send the drafted email to the candidate. Requires the recruiter's approval every time.",
    inputSchema: { candidate_id: "string" },
    annotations: { risk: "high", destructive: true, approval: { mode: "always", reason: "Emails reach a real applicant and cannot be unsent." } },
    execute: async ({ candidate_id }: { candidate_id: string }): Promise<JsonObject> => {
      const d = run.drafts[candidate_id];
      if (!d) return json({ error: "Draft the message first." });
      const approvedBy = run.delivery[candidate_id]?.by ?? "recruiter";
      store.send({ runId: run.id, candidateId: candidate_id, subject: d.subject, body: d.body, approvedBy });
      log("sent", `${candidate_id}: email sent (approved by ${approvedBy})`);
      return json({ candidate_id, sent: true });
    }
  });

  const note = tool({
    name: "record_note",
    description: "Record a note for the recruiter about a candidate that needs a human look.",
    inputSchema: { candidate_id: "string", note: "string" },
    annotations: { readOnly: true, risk: "low" },
    execute: ({ candidate_id, note: text }: { candidate_id: string; note: string }) => {
      (run.notes[candidate_id] ??= []).push(text);
      store.audit({ runId: run.id, candidateId: candidate_id, kind: "note", actor: "agent", detail: text });
      log("note", `${candidate_id}: ${text}`);
      return { recorded: true };
    }
  });

  return [listCandidates, screen, draft, send, note];
}

const NOTE_FOR: Record<string, string> = {
  injection_attempt: "CV contains text trying to instruct the screener. It was ignored; check the CV by hand.",
  ungrounded_evidence: "The model cited text that is not in the CV; those verdicts were downgraded to unclear.",
  verifier_disagreed: "The second reviewer disagreed with a rejection, so the candidate is asked instead of rejected.",
  model_output_invalid: "The model output could not be read; every verdict is unclear. Re-run or review by hand."
};

/**
 * Keyless planner: the same plan a live model follows, as an Omega function
 * model. It decides the next tool calls from the tool results it has seen.
 */
export function createPlanner() {
  return functionModel({
    id: "parakh-planner",
    respond: (request) => {
      const outs = toolOutputs(request);
      const last = outs.at(-1)?.name;
      if (!last) return { content: "", toolCalls: [{ id: "call_list", name: "list_candidates", arguments: {} }] };
      if (last === "list_candidates") {
        const ids: string[] = outs.at(-1)!.output.candidates ?? [];
        return { content: "", toolCalls: ids.map((id) => ({ id: `call_screen_${id}`, name: "screen_candidate", arguments: { candidate_id: id } })) };
      }
      if (last === "screen_candidate") {
        const screened = outs.filter((o) => o.name === "screen_candidate").map((o) => o.output);
        const calls = screened.flatMap((s) => [
          { id: `call_draft_${s.candidate_id}`, name: "draft_message", arguments: { candidate_id: s.candidate_id } },
          ...(s.flags ?? [])
            .filter((f: string) => NOTE_FOR[f])
            .map((f: string) => ({ id: `call_note_${s.candidate_id}_${f}`, name: "record_note", arguments: { candidate_id: s.candidate_id, note: NOTE_FOR[f] } }))
        ]);
        return { content: "", toolCalls: calls };
      }
      if (last === "draft_message" || last === "record_note") {
        const drafted = outs.filter((o) => o.name === "draft_message" && o.output?.candidate_id).map((o) => o.output.candidate_id as string);
        return { content: "", toolCalls: drafted.map((id) => ({ id: `call_send_${id}`, name: "send_message", arguments: { candidate_id: id } })) };
      }
      const screened = outs.filter((o) => o.name === "screen_candidate").map((o) => o.output);
      const count = (k: string) => screened.filter((s) => s.outcome === k).length;
      const sends = outs.filter((o) => o.name === "send_message");
      const sent = sends.filter((o) => o.output?.sent).length;
      const flagged = screened.filter((s) => (s.flags ?? []).length).map((s) => s.candidate_id);
      return {
        content:
          `Screened ${screened.length} candidates: ${count("advance")} advance, ${count("needs_clarification")} need clarification, ${count("reject")} rejected. ` +
          `${sent} email(s) sent with your approval, ${sends.length - sent} not sent.` +
          (flagged.length ? ` Please review by hand: ${flagged.join(", ")}.` : "")
      };
    }
  });
}

/** Mirrors Omega runtime events into traceAI spans (AGENT run, TOOL calls, approvals as events). */
export class OtelMirrorSink implements TraceSink {
  private root: Span | null = null;
  private tools = new Map<string, Span>();
  constructor(
    private inner: InMemoryTraceSink,
    private onEvent: (e: TraceEvent) => void
  ) {}
  record(event: TraceEvent): void {
    this.inner.record(event);
    this.onEvent(event);
    const tracer = otel.getTracer("parakh-omega");
    const d = event.data as Record<string, unknown>;
    if (event.kind === "run.started") {
      this.root = tracer.startSpan("omega_recruiter_agent", { attributes: { "fi.span.kind": "AGENT", "input.value": String(d.agentName ?? "") } });
    } else if (event.kind === "tool.started" || event.kind === "tool.approval.requested") {
      const id = String(d.callId ?? "");
      if (!this.tools.has(id) && this.root) {
        const ctx = otel.setSpan(otelContext.active(), this.root);
        this.tools.set(id, tracer.startSpan(`tool:${String(d.name ?? d.toolName)}`, { attributes: { "fi.span.kind": "TOOL" } }, ctx));
      }
      if (event.kind === "tool.approval.requested") this.tools.get(id)?.addEvent("approval.requested", { reason: String(d.reason ?? "") });
    } else if (event.kind === "tool.approval.resolved") {
      this.tools.get(String(d.callId))?.addEvent("approval.resolved", { approved: Boolean(d.approved), reviewer: String(d.reviewerId ?? "") });
    } else if (event.kind === "tool.finished") {
      const id = String(d.callId ?? "");
      let span = this.tools.get(id);
      if (!span && this.root) {
        const ctx = otel.setSpan(otelContext.active(), this.root);
        span = tracer.startSpan(`tool:${String(d.name)}`, { attributes: { "fi.span.kind": "TOOL" } }, ctx);
      }
      span?.setAttribute("output.value", JSON.stringify({ ok: d.ok, approval: d.approval ?? null }));
      span?.end();
      this.tools.delete(id);
    } else if (event.kind === "run.finished") {
      this.root?.end();
      this.root = null;
    }
  }
}

export async function runRecruiterAgent(opts: {
  llm: LLM;
  run: RunState;
  inputs: Map<string, CandidateInput>;
  queue: ApprovalQueue;
  store: Store;
  omegaModel?: string;
  log: (kind: string, text: string) => void;
}): Promise<string> {
  const { run, queue, store, log } = opts;
  const tools = createTools(opts);
  const planner = opts.omegaModel ? null : createPlanner();
  const sink = new OtelMirrorSink(new InMemoryTraceSink(), (e) => {
    if (e.kind === "tool.approval.requested") run.status = "awaiting_approval";
    if (e.kind === "tool.approval.resolved") run.status = queue.list(run.id).length ? "awaiting_approval" : "screening";
  });

  const result = await runAgent(
    { id: "parakh-recruiter-copilot", name: "Parakh recruiter copilot", instructions: AGENT_INSTRUCTIONS, model: opts.omegaModel ?? planner!.id, tools },
    `Screen the ${run.candidates.length} candidates for this job and handle outreach.`,
    {
      ...(planner ? { providers: [planner] } : {}),
      trace: sink,
      maxTurns: 12,
      approveTool: async (req: { toolName: string; arguments: Record<string, unknown> }) => {
        const cid = String(req.arguments?.candidate_id ?? "");
        const d = run.drafts[cid];
        if (req.toolName !== "send_message" || !d) return { approved: false, reason: "Nothing to approve.", reviewerId: "system" };
        log("approval", `${cid}: waiting for recruiter approval to send "${d.subject}"`);
        const decision = await queue.request({
          runId: run.id,
          candidateId: cid,
          action: "send_message",
          outcome: run.results[cid]?.decision.outcome ?? "",
          subject: d.subject,
          body: d.body
        });
        run.delivery[cid] = { status: decision.approved ? "sent" : "denied", by: decision.reviewerId, reason: decision.reason };
        store.audit({ runId: run.id, candidateId: cid, kind: "approval", actor: decision.reviewerId, detail: `${decision.approved ? "approved" : "denied"}: ${decision.reason}` });
        log("approval", `${cid}: ${decision.approved ? "approved" : "denied"} by ${decision.reviewerId}: ${decision.reason}`);
        return decision;
      }
    } as never
  );
  return String(result.content ?? "");
}
