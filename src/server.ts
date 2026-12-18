import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { extname, join, normalize as normPath } from "node:path";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { initTracing, tracingEnabled, withSpan } from "./tracing.ts";
import { createLLM } from "./llm/client.ts";
import { screenJob } from "./pipeline/screen.ts";
import { runRecruiterAgent, type RunState } from "./agent/agent.ts";
import { ApprovalQueue } from "./agent/approvals.ts";
import { Store, cvFingerprint } from "./store.ts";
import type { CandidateInput } from "./types.ts";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const PUBLIC = join(ROOT, "public");
const PORT = Number(process.env.PORT || 4300);
const MAX_CANDIDATES = 25;
const MAX_TEXT = 60_000;

await initTracing();
const llm = createLLM();
const omegaModel = process.env.OMEGA_MODEL?.trim() || undefined;
const store = new Store(join(ROOT, "data", "store.json"));
const queue = new ApprovalQueue(Number(process.env.APPROVAL_TIMEOUT_SECONDS || 900) * 1000);
const runs = new Map<string, RunState>();

function send(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
}

async function readBody(req: IncomingMessage): Promise<any> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > 5_000_000) throw new Error("Request too large");
    chunks.push(c as Buffer);
  }
  return chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {};
}

function samples() {
  const dir = join(ROOT, "samples");
  const cvDir = join(dir, "cvs");
  return {
    jd: readFileSync(join(dir, "jd-backend.txt"), "utf8"),
    candidates: readdirSync(cvDir)
      .filter((f) => f.endsWith(".txt"))
      .sort()
      .map((f) => ({ label: f, text: readFileSync(join(cvDir, f), "utf8") }))
  };
}

function view(run: RunState) {
  return { ...run, pending: queue.list(run.id), outbox: store.outbox(run.id), audit: store.auditLog(run.id) };
}

async function startRun(jd: string, list: { label: string; text: string }[]): Promise<RunState> {
  const inputs = new Map<string, CandidateInput>(
    list.map((c, i) => [`C${i + 1}`, { id: `C${i + 1}`, label: String(c.label || `Candidate ${i + 1}`).slice(0, 120), text: String(c.text).slice(0, MAX_TEXT) }])
  );
  const run: RunState = {
    id: randomUUID().slice(0, 8),
    createdAt: new Date().toISOString(),
    status: "analysing",
    provider: llm.name,
    agentModel: omegaModel ?? "omega scripted planner (no key)",
    candidates: [...inputs.values()].map((c) => ({ id: c.id, label: c.label })),
    results: {},
    drafts: {},
    delivery: {},
    notes: {},
    overrides: {},
    events: []
  };
  runs.set(run.id, run);
  const log = (kind: string, text: string) => run.events.push({ at: new Date().toISOString(), kind, text });
  store.audit({ runId: run.id, kind: "run", actor: "recruiter", detail: `Started screening of ${inputs.size} candidates with ${llm.name}` });

  void withSpan("parakh_screening_run", "AGENT", { runId: run.id, candidates: inputs.size }, async (span) => {
    try {
      log("job", "Reading the job description");
      run.job = await screenJob(llm, jd);
      const active = run.job.requirements.filter((r) => !r.excluded);
      const excluded = run.job.requirements.filter((r) => r.excluded);
      log("job", `${active.length} requirements to assess, ${excluded.length} excluded as unfair, ${run.job.dropped.length} dropped as ungrounded`);
      run.status = "screening";
      run.summary = await runRecruiterAgent({ llm, run, inputs, queue, store, omegaModel, log });
      run.status = "done";
      log("done", run.summary);
      span.setAttribute("output.value", run.summary);
    } catch (err) {
      run.status = "error";
      run.error = (err as Error).message;
      log("error", run.error);
    }
  });
  return run;
}

const MIME: Record<string, string> = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml" };

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://localhost");
  const path = url.pathname;
  try {
    if (req.method === "GET" && path === "/api/config") {
      return send(res, 200, { provider: llm.name, agentModel: omegaModel ?? "omega scripted planner (no key)", tracing: tracingEnabled() });
    }
    if (req.method === "GET" && path === "/api/samples") return send(res, 200, samples());
    if (req.method === "POST" && path === "/api/runs") {
      const body = await readBody(req);
      const jd = String(body.jd ?? "").trim();
      const list = Array.isArray(body.candidates) ? body.candidates.filter((c: any) => String(c?.text ?? "").trim()) : [];
      if (!jd) return send(res, 400, { error: "Paste a job description first." });
      if (!list.length) return send(res, 400, { error: "Add at least one CV." });
      if (list.length > MAX_CANDIDATES) return send(res, 400, { error: `Screen up to ${MAX_CANDIDATES} CVs at a time.` });
      const run = await startRun(jd, list);
      return send(res, 201, { id: run.id });
    }
    let m = path.match(/^\/api\/runs\/([\w-]+)$/);
    if (req.method === "GET" && m) {
      const run = runs.get(m[1]);
      return run ? send(res, 200, view(run)) : send(res, 404, { error: "Run not found. Runs are kept in memory until the server restarts." });
    }
    m = path.match(/^\/api\/approvals\/([\w-]+)$/);
    if (req.method === "POST" && m) {
      const body = await readBody(req);
      const ok = queue.resolve(m[1], body.approved === true, String(body.reason ?? "").slice(0, 300), "recruiter");
      return ok ? send(res, 200, { ok }) : send(res, 404, { error: "This approval was already answered or has expired." });
    }
    m = path.match(/^\/api\/runs\/([\w-]+)\/overrides$/);
    if (req.method === "POST" && m) {
      const run = runs.get(m[1]);
      if (!run) return send(res, 404, { error: "Run not found." });
      const body = await readBody(req);
      const cid = String(body.candidateId ?? "");
      const outcome = String(body.outcome ?? "");
      const note = String(body.note ?? "").trim().slice(0, 500);
      if (!run.results[cid]) return send(res, 400, { error: "Unknown candidate." });
      if (!["advance", "needs_clarification", "reject"].includes(outcome)) return send(res, 400, { error: "Pick an outcome." });
      if (!note) return send(res, 400, { error: "Say why you are overriding the agent. The note goes in the audit log." });
      run.overrides[cid] = { outcome, note, by: "recruiter", at: new Date().toISOString() };
      store.audit({ runId: run.id, candidateId: cid, fingerprint: cvFingerprint(run.results[cid].redaction.redactedText), kind: "override", actor: "recruiter", detail: `${run.results[cid].decision.outcome} → ${outcome}: ${note}` });
      return send(res, 200, { ok: true });
    }
    if (req.method === "GET" && !path.startsWith("/api/")) {
      const file = normPath(join(PUBLIC, path === "/" ? "index.html" : path));
      if (!file.startsWith(normPath(PUBLIC)) || !existsSync(file)) return send(res, 404, { error: "Not found" });
      res.writeHead(200, { "content-type": MIME[extname(file)] ?? "application/octet-stream" });
      return res.end(readFileSync(file));
    }
    send(res, 404, { error: "Not found" });
  } catch (err) {
    send(res, 500, { error: (err as Error).message });
  }
});

server.listen(PORT, () => {
  console.log(`Parakh running at http://localhost:${PORT}`);
  console.log(`  screening model: ${llm.name}`);
  console.log(`  agent model:     ${omegaModel ?? "omega scripted planner (no key)"}`);
  console.log(`  Future AGI tracing: ${tracingEnabled() ? "on" : "off (set FI_API_KEY and FI_SECRET_KEY)"}`);
});

process.on("SIGINT", () => {
  queue.denyAll("Server stopped before the recruiter answered (fail closed).");
  process.exit(0);
});
