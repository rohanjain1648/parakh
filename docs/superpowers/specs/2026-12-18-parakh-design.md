# Parakh — design

*Parakh* (Hindi: "to assess, to test the worth of"). Future AGI Hacks, Track 03 · Hiring.

## Intent

Recruiters spend hours screening; candidates wait weeks and never learn why.
Parakh is a screening agent that **explains every call against the job
description, cites the exact CV line behind it, never sees who the candidate
is, and never acts externally without the recruiter's approval.**

The ideas are carried over from Hulchul.in's candidate→job matching engine
(`packages/matching`, `packages/prompts/src/matching`), inverted to the
recruiter side:

| Hulchul idea | Parakh use |
|---|---|
| `grounded_requirements` with exact contiguous evidence quotes; preferred is never promoted to required | JD extraction, quotes verified in code |
| Must-have gate before ranking; similarity can't cancel a failed must-have | Deterministic decision: gate → rank |
| "Missing information is not proof" | `unclear` → *needs clarification*, never a silent reject |
| LLM verifier pass rejects false positives; "no invented facts" | Second-pass verifier before any must-have rejection |
| Rejection taxonomy (`rejectionDiagnostics.ts`) | Fixed reason codes per decision |
| Untrusted evidence fenced (`JOB_EVIDENCE_BEGIN/END`) | CV/JD fenced; injection attempts are ignored and flagged |

## Goals

1. Screen N CVs against one JD, end to end, live, on screen.
2. Every requirement verdict shows: requirement + JD quote, status, CV quote.
3. Fair by construction: name, email, phone, address, age/DOB, gender markers,
   photos and **institution names** are stripped before any model sees the CV;
   a guard blocks any outgoing prompt that still contains them.
4. JD fairness lint: discriminatory requirements in the JD itself
   (age limits, gender, "IIT/tier-1 only", photo required) are flagged and
   excluded from scoring.
5. Hallucination controls are visible: ungrounded quotes are caught,
   downgraded and counted.
6. Recruiter approval gate (Omega `approval: always`) before any message to a
   candidate; recruiter overrides are recorded in an audit log (memory).
7. Future AGI traceAI tracing + an eval set with a scored report (bonus).

## Non-goals

- Interview scheduling (stretch only), ATS integrations, real email sending
  (outbox file only), OCR of scanned CVs, auth/multi-tenant.

## Anti-goals (failure even if it "works")

- The model sets the score. (Code computes it from verified verdicts.)
- A candidate is rejected because information was missing.
- Any protected attribute reaches the model or influences the decision.
- A message reaches a candidate without a human click.

## Approaches considered

1. **Single LLM call per CV returning a score + rationale.** Fast to build;
   unverifiable, hallucination-prone, fails all four judging questions. Rejected.
2. **Deterministic pipeline with narrow LLM steps + Omega agent on top
   (chosen).** Each LLM step has one job and a code-checked output; the Omega
   agent plans the run with tools, and gates outreach behind approval.
3. **Fully autonomous Omega agent doing everything via free-form tool use.**
   Best "agent" story, but slow and flaky live with 8+ candidates; the
   decision logic would live in a prompt. Rejected for the core; its
   orchestration role is kept in (2).

## Design

**Stack (builder's call, stated):** TypeScript on Node (run via `tsx`),
`@future-agi/omega-core` (npm, works on Node 22.14 with an engine warning;
README asks for ≥22.18), `openai` SDK against OpenAI-compatible endpoints
(OpenAI, Groq, Gemini, OpenRouter) — one client, traced by
`@traceai/openai`; plain `node:http` server + a single static HTML page.
A keyless `mock` provider (deterministic heuristics) makes the demo, tests and
evals run with no key.

**Pipeline (`src/pipeline`)**
1. `extractRequirements(jd)` → `{id, text, kind, importance: required|preferred, jdQuote}[]`.
   Code drops any requirement whose `jdQuote` isn't in the JD.
2. `lintJd(requirements, jd)` → fairness flags; flagged requirements are
   marked `excluded` with reason.
3. `redact(cvText)` → `{redactedText, removed: {category, count}[]}`.
4. `guardPrompt(prompt, knownPii)` → throws `PiiLeakError` if any removed
   token or protected marker remains. Every LLM call passes through it.
5. `assess(redactedCv, requirements)` → per requirement
   `{status: met|not_met|unclear, cvQuote, reasoning}`.
   Code verifies `cvQuote` ⊂ redacted CV (normalised); failure ⇒ `unclear`
   + flag `ungrounded_evidence`.
6. `verifyRejections` — for each required `not_met`, a second independent
   LLM pass; disagreement ⇒ `unclear`.
7. `decide()` (pure code): any required `not_met` ⇒ `reject` (reason codes);
   else any required `unclear` ⇒ `needs_clarification` (+ questions);
   else `advance`. Score = 70·(required met share) + 30·(preferred met share).

**Agent (`src/agent`)** — Omega `runAgent` "Parakh recruiter copilot" with
tools: `list_candidates`, `screen_candidate`, `draft_message`,
`send_message` (`approval: always`), `record_note`. `approveTool` resolves when
the recruiter clicks Approve/Deny in the UI (pending-approval queue). Keyless:
Omega scripted model that issues the same tool calls.

**Memory/audit (`data/`)** — JSON store of runs, decisions, approvals and
recruiter overrides; shown in the UI.

**Tracing** — `@traceai/fi-core` `register()` when `FI_API_KEY`/`FI_SECRET_KEY`
set; OpenAI SDK auto-instrumented; pipeline steps wrapped in manual spans;
Omega trace events mirrored as spans.

**Evals (`evals/`)** — 2 JDs, ~10 labelled CVs incl. counterfactual pairs
(same CV, different name/gender/college) and a prompt-injection CV.
`npm run eval` reports decision accuracy, requirement-status accuracy,
grounding rate, counterfactual consistency, PII leak count. Optional Python
script pushes groundedness evals via Future AGI `ai-evaluation`.

## Left to the builder

UI layout details, default model per provider, exact regexes for redaction,
eval CV content.
