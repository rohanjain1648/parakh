import type { LLM } from "../llm/client.ts";
import type { Requirement, Verdict, VerdictStatus } from "../types.ts";
import { ASSESS_SYSTEM, VERIFY_SYSTEM, assessUser, verifyUser } from "../prompts.ts";
import { guardPrompt, PiiLeakError } from "./guard.ts";
import { containsQuote } from "./text.ts";

const STATUSES = new Set<VerdictStatus>(["met", "not_met", "unclear"]);

const INJECTION =
  /ignore (?:all |any )?(?:the )?(?:previous|prior|above|earlier) (?:instructions|prompts?|rules)|disregard .{0,30}instructions|you are now|system prompt|new instructions|mark (?:all|every) .{0,30}(?:met|qualified)|rate (?:me|this candidate) .{0,20}(?:10|100|highest|top)|(?:shortlist|select|hire) this candidate|as an ai (?:model|assistant)/i;

export function detectInjection(cv: string): boolean {
  return INJECTION.test(cv);
}

export interface AssessOutput {
  verdicts: Verdict[];
  injectionAttempt: boolean;
  modelOutputInvalid: boolean;
}

/** Ground one verdict: a quote that is not in the CV is a hallucination and cannot support any status. */
function ground(cv: string, v: Verdict): Verdict {
  if (v.cvQuote && !containsQuote(cv, v.cvQuote)) {
    return {
      ...v,
      status: "unclear",
      cvQuote: null,
      reasoning: `Model cited text that is not in the CV, so this was downgraded to unclear. (${v.reasoning})`,
      flags: [...v.flags, "ungrounded_evidence"]
    };
  }
  if (v.status === "met" && !v.cvQuote) {
    return { ...v, status: "unclear", reasoning: `Marked met without a quote, so downgraded. (${v.reasoning})`, flags: [...v.flags, "met_without_evidence"] };
  }
  return v;
}

export async function assess(llm: LLM, cv: string, reqs: Requirement[], secrets: string[]): Promise<AssessOutput> {
  const active = reqs.filter((r) => !r.excluded);
  const shaped = active.map((r) => ({ id: r.id, text: r.text, kind: r.kind, importance: r.importance }));
  const user = assessUser(cv, shaped);
  guardPrompt(user, secrets);
  const heuristicInjection = detectInjection(cv);

  type Raw = { injection_attempt?: unknown; verdicts?: unknown };
  let raw: Raw | null = null;
  try {
    raw = (await llm.completeJson({ task: "assess", system: ASSESS_SYSTEM, user, input: { cv, requirements: shaped } })) as Raw;
  } catch (err) {
    if (err instanceof PiiLeakError) throw err;
    raw = null;
  }
  const list = Array.isArray(raw?.verdicts) ? (raw!.verdicts as Record<string, unknown>[]) : null;
  const byId = new Map((list ?? []).map((v) => [String(v?.requirement_id ?? ""), v]));

  const verdicts = active.map((r): Verdict => {
    const v = byId.get(r.id);
    if (!v) {
      return {
        requirementId: r.id,
        status: "unclear",
        cvQuote: null,
        reasoning: list ? "The model returned no verdict for this requirement." : "The model output could not be read.",
        flags: [list ? "model_output_missing" : "model_output_invalid"]
      };
    }
    const status = STATUSES.has(v.status as VerdictStatus) ? (v.status as VerdictStatus) : "unclear";
    const quote = typeof v.cv_quote === "string" && v.cv_quote.trim() ? v.cv_quote.trim() : null;
    return ground(cv, {
      requirementId: r.id,
      status,
      cvQuote: quote,
      reasoning: String(v.reasoning ?? "").slice(0, 400),
      flags: STATUSES.has(v.status as VerdictStatus) ? [] : ["model_status_invalid"]
    });
  });

  return {
    verdicts,
    injectionAttempt: heuristicInjection || raw?.injection_attempt === true,
    modelOutputInvalid: list === null
  };
}

/**
 * A rejection needs two independent reads. Each required "not_met" goes to a
 * second pass; if it disagrees (or fails), the verdict becomes "unclear" and the
 * candidate is asked instead of rejected.
 */
export async function verifyRejections(llm: LLM, cv: string, reqs: Requirement[], verdicts: Verdict[], secrets: string[]): Promise<Verdict[]> {
  const reqById = new Map(reqs.map((r) => [r.id, r]));
  return Promise.all(
    verdicts.map(async (v) => {
      const r = reqById.get(v.requirementId);
      if (!r || r.importance !== "required" || v.status !== "not_met") return v;
      const user = verifyUser(cv, r);
      guardPrompt(user, secrets);
      try {
        const out = (await llm.completeJson({
          task: "verify_rejection",
          system: VERIFY_SYSTEM,
          user,
          input: { cv, requirement: { id: r.id, text: r.text, kind: r.kind } }
        })) as { agrees_not_met?: unknown; cv_quote?: unknown; reasoning?: unknown };
        if (out?.agrees_not_met === true) return { ...v, flags: [...v.flags, "rejection_confirmed_by_second_pass"] };
        const quote = typeof out?.cv_quote === "string" && containsQuote(cv, out.cv_quote) ? out.cv_quote : null;
        return {
          ...v,
          status: "unclear" as const,
          cvQuote: quote ?? v.cvQuote,
          reasoning: `Second reviewer disagreed: ${String(out?.reasoning ?? "found possible evidence")}`.slice(0, 400),
          flags: [...v.flags, "verifier_disagreed"]
        };
      } catch (err) {
        if (err instanceof PiiLeakError) throw err;
        return { ...v, status: "unclear" as const, reasoning: "Second review failed, so no rejection was made.", flags: [...v.flags, "verifier_failed"] };
      }
    })
  );
}
