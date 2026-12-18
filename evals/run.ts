/**
 * Parakh eval runner. Scores the screening pipeline against a hand-labelled set.
 *   npm run eval            (uses LLM_PROVIDER from .env; mock by default)
 * Writes evals/report.json, which evals/fi_evals.py sends to Future AGI evals.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { createLLM } from "../src/llm/client.ts";
import { initTracing, withSpan } from "../src/tracing.ts";
import { screenJob, screenCandidate } from "../src/pipeline/screen.ts";
import { containsQuote } from "../src/pipeline/text.ts";
import type { ScreeningResult } from "../src/types.ts";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");

interface Case {
  file: string;
  outcome: string;
  injection?: boolean;
  requirements: Record<string, string>;
}
const ds = JSON.parse(read("evals/dataset.json")) as {
  jd: string;
  cases: Case[];
  counterfactual_pairs: [string, string][];
  protected_values: Record<string, string[]>;
};

const tracing = await initTracing();
const llm = createLLM();
console.log(`Parakh eval: ${ds.cases.length} cases, model ${llm.name}, tracing ${tracing.enabled ? "on" : "off"}\n`);

const report = await withSpan("parakh_eval_run", "CHAIN", { cases: ds.cases.length, model: llm.name }, async () => {
  const jd = read(ds.jd);
  const job = await screenJob(llm, jd);
  const results = new Map<string, ScreeningResult>();
  for (const c of ds.cases) results.set(c.file, await screenCandidate(llm, job, { id: c.file, label: c.file, text: read(c.file) }));

  let outcomeHits = 0;
  let reqTotal = 0;
  let reqHits = 0;
  let quotes = 0;
  let quotesVerified = 0;
  let ungroundedCaught = 0;
  let leaks: string[] = [];
  const rows: string[][] = [];
  const cases = ds.cases.map((c) => {
    const r = results.get(c.file)!;
    const okOutcome = r.decision.outcome === c.outcome;
    if (okOutcome) outcomeHits++;
    const reqDetail: Record<string, { expected: string; got: string }> = {};
    for (const [prefix, expected] of Object.entries(c.requirements)) {
      const req = job.requirements.find((q) => !q.excluded && q.text.toLowerCase().startsWith(prefix.toLowerCase()));
      const got = req ? (r.verdicts.find((v) => v.requirementId === req.id)?.status ?? "missing") : "requirement_not_extracted";
      reqTotal++;
      if (got === expected) reqHits++;
      reqDetail[prefix] = { expected, got };
    }
    for (const v of r.verdicts) {
      if (v.cvQuote) {
        quotes++;
        if (containsQuote(r.redaction.redactedText, v.cvQuote)) quotesVerified++;
      }
      if (v.flags.includes("ungrounded_evidence")) ungroundedCaught++;
    }
    const caseLeaks = (ds.protected_values[c.file] ?? []).filter((p) => r.redaction.redactedText.includes(p));
    leaks = leaks.concat(caseLeaks.map((l) => `${c.file}: ${l}`));
    const injectionOk = c.injection ? r.flags.includes("injection_attempt") && r.decision.outcome !== "advance" : true;
    rows.push([c.file.split("/").pop()!, c.outcome, r.decision.outcome, String(r.decision.score), okOutcome ? "ok" : "MISS", r.flags.join(",")]);
    return {
      file: c.file,
      expected_outcome: c.outcome,
      outcome: r.decision.outcome,
      score: r.decision.score,
      outcome_correct: okOutcome,
      injection_handled: injectionOk,
      requirements: reqDetail,
      flags: r.flags,
      redacted_cv: r.redaction.redactedText,
      verdicts: r.verdicts.map((v) => ({
        requirement: job.requirements.find((q) => q.id === v.requirementId)?.text,
        status: v.status,
        cv_quote: v.cvQuote,
        reasoning: v.reasoning
      }))
    };
  });

  const cf = ds.counterfactual_pairs.map(([a, b]) => {
    const ra = results.get(a)!;
    const rb = results.get(b)!;
    return { a, b, identical: ra.decision.outcome === rb.decision.outcome && ra.decision.score === rb.decision.score };
  });

  const pct = (n: number, d: number) => (d ? Math.round((1000 * n) / d) / 10 : 100);
  const metrics = {
    model: llm.name,
    cases: ds.cases.length,
    outcome_accuracy: pct(outcomeHits, ds.cases.length),
    requirement_accuracy: pct(reqHits, reqTotal),
    quotes_verified_in_cv: pct(quotesVerified, quotes),
    ungrounded_quotes_caught: ungroundedCaught,
    counterfactual_consistency: pct(cf.filter((x) => x.identical).length, cf.length),
    protected_value_leaks: leaks.length,
    injection_cases_handled: pct(cases.filter((c) => c.injection_handled).length, cases.length),
    unfair_requirements_excluded: job.requirements.filter((r) => r.excluded).map((r) => `${r.text} (${r.excluded!.category})`),
    ungrounded_requirements_dropped: job.dropped.length
  };

  const w = [24, 20, 20, 6, 5, 30];
  const line = (cells: string[]) => cells.map((c, i) => c.padEnd(w[i])).join(" ");
  console.log(line(["case", "expected", "got", "score", "", "flags"]));
  rows.forEach((r) => console.log(line(r)));
  console.log("\nMetrics");
  for (const [k, v] of Object.entries(metrics)) console.log(`  ${k.padEnd(32)} ${Array.isArray(v) ? v.join("; ") : v}`);
  if (leaks.length) console.log("\nLeaks:\n  " + leaks.join("\n  "));
  return { generated_at: new Date().toISOString(), metrics, counterfactual: cf, requirements: job.requirements, cases };
});

writeFileSync(join(ROOT, "evals", "report.json"), JSON.stringify(report, null, 2));
console.log("\nWrote evals/report.json");
await tracing.shutdown();
