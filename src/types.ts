export type RequirementKind =
  | "skill"
  | "experience"
  | "education"
  | "certification"
  | "language"
  | "other";

export type Importance = "required" | "preferred";

export interface Requirement {
  id: string;
  text: string;
  kind: RequirementKind;
  importance: Importance;
  /** Exact contiguous quote from the job description that states this requirement. */
  jdQuote: string;
  /** Set by the fairness lint: this requirement is not assessed or scored. */
  excluded?: { reason: string; category: string };
}

export type VerdictStatus = "met" | "not_met" | "unclear";

export interface Verdict {
  requirementId: string;
  status: VerdictStatus;
  /** Exact quote from the redacted CV supporting the status, or null. */
  cvQuote: string | null;
  reasoning: string;
  flags: string[];
}

export type Outcome = "advance" | "needs_clarification" | "reject";

export interface Decision {
  outcome: Outcome;
  /** 0-100, computed in code from verified verdicts. Never produced by a model. */
  score: number;
  reasonCodes: string[];
  /** Clarifying questions for the candidate when information is missing. */
  questions: string[];
}

export interface RedactionReport {
  text: string;
  removed: { category: string; count: number }[];
  /** Raw values removed. Never sent to a model; used by the prompt guard. */
  secrets: string[];
}

export interface StepLog {
  step: string;
  ms: number;
  detail?: string;
}

export interface JobAnalysis {
  jd: string;
  requirements: Requirement[];
  dropped: { text: string; reason: string }[];
}

export interface ScreeningResult {
  candidateId: string;
  label: string;
  redaction: { removed: RedactionReport["removed"]; redactedText: string };
  verdicts: Verdict[];
  decision: Decision;
  flags: string[];
  steps: StepLog[];
}

export interface CandidateInput {
  id: string;
  /** Display label for the recruiter (e.g. file name). Never sent to the model. */
  label: string;
  text: string;
}
