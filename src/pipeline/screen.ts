import type { LLM } from "../llm/client.ts";
import type { CandidateInput, JobAnalysis, ScreeningResult, StepLog } from "../types.ts";
import { extractRequirements } from "./extract.ts";
import { lintJd } from "./jdLint.ts";
import { redact } from "./redact.ts";
import { assess, verifyRejections } from "./assess.ts";
import { decide } from "./decide.ts";
import { withSpan } from "../tracing.ts";

export class NoRequirementsError extends Error {
  constructor() {
    super("No assessable requirements were found in this job description. Add a Requirements section with the must-haves.");
    this.name = "NoRequirementsError";
  }
}

export async function screenJob(llm: LLM, jd: string): Promise<JobAnalysis> {
  return withSpan("analyse_job_description", "CHAIN", { jd }, async () => {
    const extracted = await withSpan("extract_requirements", "CHAIN", { jd }, () => extractRequirements(llm, jd));
    const requirements = await withSpan("fairness_lint_jd", "GUARDRAIL", extracted.requirements, async () => lintJd(extracted.requirements));
    if (!requirements.some((r) => !r.excluded)) throw new NoRequirementsError();
    return { jd, requirements, dropped: extracted.dropped };
  });
}

async function timed<T>(steps: StepLog[], step: string, fn: () => Promise<T>, detail?: (t: T) => string): Promise<T> {
  const t0 = performance.now();
  const out = await fn();
  steps.push({ step, ms: Math.round(performance.now() - t0), ...(detail ? { detail: detail(out) } : {}) });
  return out;
}

export async function screenCandidate(llm: LLM, job: JobAnalysis, cand: CandidateInput): Promise<ScreeningResult> {
  return withSpan(
    "screen_candidate",
    "CHAIN",
    { candidateId: cand.id },
    async (span) => {
      const steps: StepLog[] = [];
      // The raw CV never enters a span or a prompt: only the redacted text does.
      const red = await timed(steps, "redact", async () => redact(cand.text), (r) => r.removed.map((x) => `${x.category}×${x.count}`).join(", ") || "nothing found");
      await withSpan("redact_identity", "GUARDRAIL", { removed: red.removed }, async () => red.removed);

      const assessed = await timed(steps, "assess", () =>
        withSpan("assess_evidence", "CHAIN", { cv: red.text }, () => assess(llm, red.text, job.requirements, red.secrets))
      );
      const verdicts = await timed(steps, "verify_rejections", () =>
        withSpan("verify_rejections", "EVALUATOR", { verdicts: assessed.verdicts }, () =>
          verifyRejections(llm, red.text, job.requirements, assessed.verdicts, red.secrets)
        )
      );
      const decision = await timed(steps, "decide", async () => decide(job.requirements, verdicts), (d) => `${d.outcome} ${d.score}`);

      const flags = new Set<string>();
      if (assessed.injectionAttempt) flags.add("injection_attempt");
      if (assessed.modelOutputInvalid) flags.add("model_output_invalid");
      for (const v of verdicts) for (const f of v.flags) if (f !== "rejection_confirmed_by_second_pass") flags.add(f);

      span.setAttribute("parakh.outcome", decision.outcome);
      span.setAttribute("parakh.score", decision.score);
      span.setAttribute("parakh.flags", [...flags].join(","));
      return {
        candidateId: cand.id,
        label: cand.label,
        redaction: { removed: red.removed, redactedText: red.text },
        verdicts,
        decision,
        flags: [...flags],
        steps
      };
    }
  );
}
