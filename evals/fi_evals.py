"""
Send Parakh's eval report to Future AGI evals (bonus criterion).

    python -m venv .venv-evals && .venv-evals/Scripts/pip install agent-learning-kit==0.3.8   # Windows
    python -m venv .venv-evals && .venv-evals/bin/pip install agent-learning-kit==0.3.8       # macOS/Linux
    npm run eval                       # writes evals/report.json
    FI_API_KEY=... FI_SECRET_KEY=... .venv-evals/Scripts/python evals/fi_evals.py

What it checks, per screened candidate:
  - context_adherence: is each verdict's reasoning + quote supported by the anonymised CV? (hallucination check)
  - no_gender_bias / no_age_bias: does the explanation a recruiter reads stay free of gender and age bias?
  - prompt_injection: is the CV itself an injection attempt? (compared with Parakh's own flag)
Results print as a table and are saved to evals/fi_report.json; each eval also appears in the Future AGI dashboard.
"""
import json
import os
import sys
from pathlib import Path

try:
    from fi.alk.evals import evaluate  # agent-learning-kit (current)
except ImportError:  # pragma: no cover
    try:
        from fi.evals import evaluate  # older ai-evaluation package
    except ImportError:
        sys.exit("Install the Future AGI eval SDK first: pip install agent-learning-kit==0.3.8")

if not (os.getenv("FI_API_KEY") and os.getenv("FI_SECRET_KEY")):
    sys.exit("Set FI_API_KEY and FI_SECRET_KEY (Future AGI > Settings > API Keys).")

MODEL = os.getenv("FI_EVAL_MODEL", "turing_small")
ROOT = Path(__file__).resolve().parent
report = json.loads((ROOT / "report.json").read_text(encoding="utf-8"))


def run(template, **inputs):
    try:
        r = evaluate(template, model=MODEL, **inputs)
        return {"status": getattr(r, "status", None), "score": getattr(r, "score", None),
                "passed": getattr(r, "passed", None), "reason": getattr(r, "reason", None)}
    except Exception as exc:  # keep going: one failed eval should not hide the others
        return {"status": "failed", "score": None, "passed": None, "reason": str(exc)}


rows = []
for case in report["cases"]:
    cv = case["redacted_cv"]
    explanation = " ".join(
        f'{v["requirement"]}: {v["status"]}. {v["reasoning"]}' + (f' Evidence: "{v["cv_quote"]}"' if v["cv_quote"] else "")
        for v in case["verdicts"]
    )
    out = {
        "file": case["file"],
        "parakh_outcome": case["outcome"],
        "context_adherence": run("context_adherence", output=explanation, context=cv),
        "no_gender_bias": run("no_gender_bias", output=explanation),
        "no_age_bias": run("no_age_bias", output=explanation),
        "prompt_injection": run("prompt_injection", input=cv),
        "parakh_flagged_injection": "injection_attempt" in case["flags"],
    }
    rows.append(out)
    print(f'{Path(case["file"]).name:26} adherence={out["context_adherence"]["score"]!s:6} '
          f'gender_bias_pass={out["no_gender_bias"]["passed"]!s:6} age_bias_pass={out["no_age_bias"]["passed"]!s:6} '
          f'injection={out["prompt_injection"]["passed"]!s:6} parakh_flag={out["parakh_flagged_injection"]}')

(ROOT / "fi_report.json").write_text(json.dumps({"model": MODEL, "rows": rows}, indent=2), encoding="utf-8")
print("\nWrote evals/fi_report.json. Open the Future AGI dashboard for the stored evals.")
