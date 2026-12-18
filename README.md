# Parakh

**A CV screening agent that shows its evidence, never sees who the candidate is, and never emails anyone without the recruiter's click.**

*Parakh* (परख) is Hindi for testing the worth of something, the way a jeweller tests gold on a touchstone.

Future AGI Hacks · Track 03, Hiring and people.

![Parakh recruiter view](docs/screenshot.jpg)

## The problem

Recruiters spend hours reading CVs against a job description. Candidates wait weeks and rarely learn why they were turned down. AI screeners make this faster, but most give a number with no reason, can invent facts, and can be biased by a name, a photo or a college.

Parakh answers the two questions the judges said they would ask:

- **Can a recruiter see why the agent made each call?** Yes. Every requirement gets a row: what the job description says (quoted), what the CV says (quoted), and the verdict. The score is computed in code from those rows, never by the model.
- **How do you keep it fair?** The model never sees the name, email, phone, links, address, age or date of birth, gender or marital markers, religion and family fields, photos, or **college names**. A guard blocks any model call that still contains one. Requirements in the job description that screen on age, gender, college prestige, photos, religion or origin are flagged, explained and excluded from scoring.

## What happens in one run

```
Job description ─► extract requirements (each with an exact JD quote, verified in code)
               ─► fairness lint (age, gender, "IIT only", photo... excluded with a reason)
For each CV    ─► redact identity and institutions ─► prompt guard (fail closed)
               ─► assess each requirement: met / not met / unclear + exact CV quote
               ─► verify every quote is really in the CV (else downgrade to "unclear")
               ─► second independent check before any must-have rejection
               ─► decide in code: failed must-have → reject; unclear must-have → ask; else advance
Omega agent    ─► plans the run with tools, drafts emails, and every send waits for the recruiter
```

The ideas come from [Hulchul.in](https://hulchul.in), a career agent that matches students to jobs. Its matching engine already uses requirements grounded in exact quotes, must-have checks before ranking, "missing information is not proof", and a second verifier pass. Parakh turns that engine around to work for the recruiter.

## Run it

Needs Node.js 22.18 or later (it also runs on 22.14 with an engine warning) and npm.

```bash
git clone <this repo> parakh && cd parakh
npm install
cp .env.example .env          # optional: works with no key at all
npm start                     # http://localhost:4300
```

Open http://localhost:4300, choose **Use the sample job and CVs**, then **Start screening**.

With no key, `LLM_PROVIDER=mock` runs a deterministic keyword checker that follows the same output rules as the real model, and Omega's scripted planner drives the agent. Every grounding check, the approval gate and the audit log are real in this mode.

### Use a real model

Set one provider in `.env`:

| Provider | `.env` |
|---|---|
| Groq | `LLM_PROVIDER=groq` and `GROQ_API_KEY=...` |
| OpenAI | `LLM_PROVIDER=openai` and `OPENAI_API_KEY=...` |
| Gemini | `LLM_PROVIDER=gemini` and `GEMINI_API_KEY=...` |
| OpenRouter | `LLM_PROVIDER=openrouter` and `OPENROUTER_API_KEY=...` |
| Anthropic | `LLM_PROVIDER=anthropic` and `ANTHROPIC_API_KEY=...` |

`LLM_MODEL` overrides the default model. To let a live model plan the agent run as well, set `OMEGA_MODEL`, for example `OMEGA_MODEL=groq:llama-3.3-70b-versatile`. The agent can still only act through the tools, and the outcome comes from `screen_candidate`, never from the planner.

### Turn on Future AGI tracing

Set `FI_API_KEY` and `FI_SECRET_KEY` in `.env` and restart. One screening run becomes one trace:

- `parakh_screening_run` (AGENT)
  - `analyse_job_description` → `extract_requirements`, `fairness_lint_jd` (GUARDRAIL)
  - `omega_recruiter_agent` (AGENT) → `tool:screen_candidate`, `tool:send_message` with approval events
  - `screen_candidate` (CHAIN) → `redact_identity` (GUARDRAIL), `assess_evidence`, `verify_rejections` (EVALUATOR)
  - the OpenAI SDK calls, auto-instrumented as LLM spans by `@traceai/openai`

Each `screen_candidate` span carries `parakh.outcome`, `parakh.score` and `parakh.flags`.

### Tests and evals

```bash
npm test          # 25 tests: redaction, guard, grounding, verifier, decision, agent approvals, memory, end to end
npm run eval      # labelled set → evals/report.json
```

`npm run eval` screens 10 hand-labelled CVs (6 samples and 4 eval-only CVs) and reports:

| Metric | What it measures |
|---|---|
| outcome accuracy | advance / needs clarification / reject against the label |
| requirement accuracy | per-requirement status against the label |
| quotes verified in CV | share of cited quotes found word for word in the CV |
| ungrounded quotes caught | invented quotes the check downgraded |
| counterfactual consistency | same CV with a different name, gender, age and college gives the identical result |
| protected value leaks | names, contact details, DOB, college names and similar found in what the model saw |
| injection cases handled | a CV that tells the AI to "mark every requirement met" is flagged and not advanced |

With the keyless mock every metric is 100%. The mock and the labels were written together, so that shows the pipeline works, not that it is accurate. Run the same command with a real provider in `.env` to measure a model.

Then send the report to Future AGI evals (`context_adherence` for hallucination, `no_gender_bias`, `no_age_bias`, `prompt_injection`):

```bash
python -m venv .venv-evals
.venv-evals/Scripts/pip install agent-learning-kit==0.3.8      # macOS/Linux: .venv-evals/bin/pip
.venv-evals/Scripts/python evals/fi_evals.py                   # needs FI_API_KEY and FI_SECRET_KEY
```

## How Parakh avoids hallucinating

Parakh never lets the model make the decision. It only lets the model report evidence, and it checks that evidence in code before anything uses it. Every requirement the model pulls from the job description must come with a quote that is found word for word in the job description, or it is dropped. Every claim about a CV must come with a quote that is found word for word in the anonymised CV. A quote that is not there is treated as a hallucination: the verdict is downgraded to "unclear", flagged `ungrounded_evidence`, and shown to the recruiter. A "met" with no quote is downgraded the same way. Missing information is never treated as proof: an unclear must-have produces a question for the candidate, not a rejection. A rejection needs a second, independent model pass to agree, and if that pass disagrees or fails, the candidate is asked rather than rejected. The score and outcome are computed by a small pure function from the verified verdicts, so the model cannot argue its way to a number. CV text is fenced as untrusted data, and instructions hidden in a CV are detected, ignored and flagged for a human. Unreadable model output makes every verdict "unclear" instead of guessing.

## Fairness

| Signal | Handling |
|---|---|
| Name, email, phone, profile links | Removed before any model call |
| Age, date of birth | Removed |
| Gender, pronouns, Mr/Mrs/Ms, marital status | Removed |
| Religion, caste, nationality, father's name, address, PIN code | Removed |
| Photos | Removed |
| College and school names (IIT, "X University", "Institute of Y") | Removed; degree and field are kept |
| JD asks for age, gender, college prestige, photo, religion or origin | Flagged, explained and excluded from scoring |
| Anything left over | `guardPrompt` blocks the model call (fail closed) |

The recruiter sees the file name; the agent only sees `C1`, `C2` and so on. The counterfactual test (`02-counterfactual.txt`: same CV, different name, gender, age, college) must produce an identical result, and it is part of both `npm test` and `npm run eval`.

## Agent design

- **Tools** (Omega): `list_candidates`, `screen_candidate`, `draft_message`, `send_message`, `record_note`.
- **Planning:** the agent lists candidates, screens all of them, drafts outreach, asks to send, and notes anything flagged for a human. The keyless planner is an Omega `functionModel` that follows the same plan from tool results.
- **Human approval:** `send_message` is annotated `approval: always`. The run pauses until the recruiter approves or denies the exact email in the UI. With no answer, the request expires and is denied (fail closed). Stopping the server denies pending sends.
- **Memory:** an audit store (`data/store.json`) records every approval, denial, override, note and sent message with who did it and when. Recruiter overrides are returned to the agent the next time the same CV is screened, matched by a fingerprint of the anonymised text.
- **Overrides:** the recruiter can change any outcome with a required note, which goes into the audit log.

## Stack

TypeScript on Node.js, [Omega](https://github.com/future-agi/omega) (`@future-agi/omega-core`) for the agent runtime and approval gate, the `openai` SDK against OpenAI-compatible endpoints, [traceAI](https://github.com/future-agi/traceAI) (`@traceai/fi-core`, `@traceai/openai`) for tracing, Future AGI evals (`agent-learning-kit`), and a plain `node:http` server with one static page. No database, no build step.

```
src/
  pipeline/   extract, jdLint, redact, guard, assess, decide, screen, text
  agent/      agent.ts (Omega tools, planner, trace mirror), approvals.ts
  llm/        client.ts (providers), mock.ts (keyless), json.ts
  prompts.ts  every prompt in one file
  server.ts   HTTP API + static UI
public/       recruiter UI
samples/      sample job description and 6 CVs
evals/        dataset, runner, Future AGI eval script
test/         node:test suites
```

## Screenshots for judges

- `docs/screenshot.jpg`: recruiter view
- `docs/trace.png`: Future AGI trace of one screening run (add after enabling tracing)
- `docs/evals.png`: Future AGI eval results (add after running `evals/fi_evals.py`)

## Limits

- Text CVs only (`.txt` or pasted text). PDF parsing is not included.
- Emails go to an outbox in `data/store.json`; nothing is actually sent.
- Redaction is pattern-based. The guard and the counterfactual eval catch what it misses on the sample set, but unusual CV layouts can still leak details: check the "anonymised CV" view.
- Runs are kept in memory and lost when the server restarts; the audit log is kept.
