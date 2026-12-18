import type { Decision, Requirement, Verdict } from "../types.ts";

export const SCORE_WEIGHTS = { required: 70, preferred: 30 } as const;

export function clarifyingQuestion(r: Requirement): string {
  switch (r.kind) {
    case "experience":
      return `Your CV does not say this clearly: "${r.text}". How many years of relevant experience do you have?`;
    case "education":
      return `Could you share your degree and field of study? (The job asks for: ${r.text})`;
    case "certification":
      return `Do you hold this certification: ${r.text}?`;
    default:
      return `Could you tell us about your experience with: ${r.text}?`;
  }
}

/**
 * Pure code. The model reports evidence; this function makes the call.
 * Gate first (a failed must-have cannot be outweighed), then rank.
 */
export function decide(reqs: Requirement[], verdicts: Verdict[]): Decision {
  const active = reqs.filter((r) => !r.excluded);
  const status = new Map(verdicts.map((v) => [v.requirementId, v.status]));
  const required = active.filter((r) => r.importance === "required");
  const preferred = active.filter((r) => r.importance === "preferred");
  const share = (list: Requirement[]) => (list.length ? list.filter((r) => status.get(r.id) === "met").length / list.length : 1);
  const score = Math.round(SCORE_WEIGHTS.required * share(required) + SCORE_WEIGHTS.preferred * share(preferred));

  const failed = required.filter((r) => status.get(r.id) === "not_met");
  if (failed.length) {
    return { outcome: "reject", score, reasonCodes: failed.map((r) => `missing_required:${r.id}`), questions: [] };
  }
  const unclear = required.filter((r) => (status.get(r.id) ?? "unclear") === "unclear");
  if (unclear.length) {
    return {
      outcome: "needs_clarification",
      score,
      reasonCodes: unclear.map((r) => `unclear_required:${r.id}`),
      questions: unclear.map(clarifyingQuestion)
    };
  }
  return { outcome: "advance", score, reasonCodes: ["all_required_met"], questions: [] };
}
