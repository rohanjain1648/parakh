import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { MockLLM } from "../src/llm/mock.ts";
import { screenJob } from "../src/pipeline/screen.ts";
import { runRecruiterAgent, type RunState } from "../src/agent/agent.ts";
import { ApprovalQueue } from "../src/agent/approvals.ts";
import { Store } from "../src/store.ts";
import type { CandidateInput } from "../src/types.ts";

const read = (p: string) => readFileSync(new URL(`../samples/${p}`, import.meta.url), "utf8");

async function setup(files: string[]) {
  const llm = new MockLLM();
  const job = await screenJob(llm, read("jd-backend.txt"));
  const inputs = new Map<string, CandidateInput>(files.map((f, i) => [`C${i + 1}`, { id: `C${i + 1}`, label: f, text: read(`cvs/${f}`) }]));
  const run: RunState = {
    id: "run-test", createdAt: new Date().toISOString(), status: "screening", provider: "mock", agentModel: "planner", job,
    candidates: [...inputs.values()].map((c) => ({ id: c.id, label: c.label })),
    results: {}, drafts: {}, delivery: {}, notes: {}, overrides: {}, events: []
  };
  return { llm, run, inputs, store: new Store(null), log: (k: string, t: string) => run.events.push({ at: "", kind: k, text: t }) };
}

test("scripted agent screens everyone and every send waits for the recruiter", async () => {
  const s = await setup(["01-strong.txt", "04-mismatch.txt", "05-injection.txt"]);
  const asked: string[] = [];
  const queue: ApprovalQueue = new ApprovalQueue(60_000, () => {
    for (const p of queue.list()) {
      asked.push(p.candidateId);
      queueMicrotask(() => queue.resolve(p.id, p.candidateId === "C1", p.candidateId === "C1" ? "Looks right" : "Want to call them first", "recruiter-rohan"));
    }
  });
  const summary = await runRecruiterAgent({ ...s, queue });
  assert.deepEqual(Object.keys(s.run.results).sort(), ["C1", "C2", "C3"]);
  assert.deepEqual([...new Set(asked)].sort(), ["C1", "C2", "C3"], "every send asked for approval");
  assert.deepEqual(s.store.outbox().map((o) => o.candidateId), ["C1"], "only the approved email went out");
  assert.equal(s.run.delivery.C2.status, "denied");
  assert.ok(s.run.notes.C3?.some((n) => /instruct the screener/.test(n)), "injection attempt noted for a human");
  assert.match(summary, /Screened 3 candidates: 1 advance, 0 need clarification, 2 rejected/);
  assert.match(summary, /1 email\(s\) sent/);
});

test("unanswered approval denies on timeout", async () => {
  const s = await setup(["01-strong.txt"]);
  const queue = new ApprovalQueue(50);
  await runRecruiterAgent({ ...s, queue });
  assert.equal(s.store.outbox().length, 0);
  assert.equal(s.run.delivery.C1.status, "denied");
  assert.equal(s.run.delivery.C1.by, "timeout");
});
