import { test } from "node:test";
import assert from "node:assert/strict";
import { decide } from "../src/pipeline/decide.ts";
import type { Requirement, Verdict, VerdictStatus } from "../src/types.ts";

const R = (id: string, importance: "required" | "preferred", extra: Partial<Requirement> = {}): Requirement => ({
  id, text: `req ${id}`, kind: "skill", importance, jdQuote: `req ${id}`, ...extra
});
const V = (id: string, status: VerdictStatus): Verdict => ({ requirementId: id, status, cvQuote: status === "met" ? "q" : null, reasoning: "", flags: [] });

const reqs = [R("r1", "required"), R("r2", "required"), R("p1", "preferred"), R("p2", "preferred")];

test("a failed must-have rejects regardless of everything else", () => {
  const d = decide(reqs, [V("r1", "met"), V("r2", "not_met"), V("p1", "met"), V("p2", "met")]);
  assert.equal(d.outcome, "reject");
  assert.deepEqual(d.reasonCodes, ["missing_required:r2"]);
  assert.equal(d.score, 65);
});

test("missing information asks instead of rejecting", () => {
  const d = decide(reqs, [V("r1", "met"), V("r2", "unclear"), V("p1", "met"), V("p2", "met")]);
  assert.equal(d.outcome, "needs_clarification");
  assert.equal(d.questions.length, 1);
  assert.match(d.questions[0], /req r2/);
});

test("all required met and 1 of 2 preferred advances with score 85", () => {
  const d = decide(reqs, [V("r1", "met"), V("r2", "met"), V("p1", "met"), V("p2", "not_met")]);
  assert.deepEqual(d, { outcome: "advance", score: 85, reasonCodes: ["all_required_met"], questions: [] });
});

test("excluded (unfair) requirements are ignored", () => {
  const withUnfair = [...reqs, R("r3", "required", { excluded: { category: "age", reason: "x" } })];
  const d = decide(withUnfair, [V("r1", "met"), V("r2", "met"), V("p1", "met"), V("p2", "met")]);
  assert.equal(d.outcome, "advance");
  assert.equal(d.score, 100);
});
