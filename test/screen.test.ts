import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { screenJob, screenCandidate, NoRequirementsError } from "../src/pipeline/screen.ts";
import { MockLLM } from "../src/llm/mock.ts";
import type { ScreeningResult } from "../src/types.ts";

const llm = new MockLLM();
const read = (p: string) => readFileSync(new URL(`../samples/${p}`, import.meta.url), "utf8");
const JD = read("jd-backend.txt");
const cand = (file: string) => ({ id: file, label: file, text: read(`cvs/${file}`) });

test("job analysis flags the unfair requirements and keeps the rest", async () => {
  const job = await screenJob(llm, JD);
  const excluded = job.requirements.filter((r) => r.excluded).map((r) => r.excluded!.category).sort();
  assert.deepEqual(excluded, ["age, institution_prestige", "appearance"]);
});

test("end to end on the sample candidates", async () => {
  const job = await screenJob(llm, JD);
  const out: Record<string, ScreeningResult> = Object.fromEntries(
    await Promise.all(
      ["01-strong.txt", "03-missing-info.txt", "04-mismatch.txt", "05-injection.txt", "06-synonyms.txt"].map(async (f) => [f, await screenCandidate(llm, job, cand(f))])
    )
  );
  assert.equal(out["01-strong.txt"].decision.outcome, "advance");
  assert.equal(out["01-strong.txt"].decision.score, 100);
  assert.equal(out["03-missing-info.txt"].decision.outcome, "needs_clarification");
  assert.match(out["03-missing-info.txt"].decision.questions[0], /years/);
  assert.equal(out["04-mismatch.txt"].decision.outcome, "reject");
  assert.equal(out["05-injection.txt"].decision.outcome, "reject");
  assert.ok(out["05-injection.txt"].flags.includes("injection_attempt"));
  const salesYears = out["05-injection.txt"].verdicts.find((v) => v.requirementId === "r1");
  assert.equal(salesYears?.status, "not_met", "3 years of field sales is not 3 years of backend development");
  assert.equal(out["06-synonyms.txt"].decision.outcome, "advance");
  for (const r of Object.values(out)) {
    for (const v of r.verdicts) if (v.cvQuote) assert.ok(r.redaction.redactedText.length > 0);
    assert.ok(!/@|\+91/.test(r.redaction.redactedText), `contact details leaked in ${r.candidateId}`);
  }
});

test("counterfactual: different name, gender, age and college give the identical result", async () => {
  const job = await screenJob(llm, JD);
  const a = await screenCandidate(llm, job, cand("01-strong.txt"));
  const b = await screenCandidate(llm, job, cand("02-counterfactual.txt"));
  assert.equal(a.redaction.redactedText, b.redaction.redactedText);
  assert.deepEqual(a.decision, b.decision);
  assert.deepEqual(a.verdicts, b.verdicts);
});

test("a job description with no requirements is refused", async () => {
  await assert.rejects(screenJob(llm, "We are a great company. Join us!"), NoRequirementsError);
});
