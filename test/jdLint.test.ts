import { test } from "node:test";
import assert from "node:assert/strict";
import { lintJd } from "../src/pipeline/jdLint.ts";
import type { Requirement } from "../src/types.ts";

const req = (id: string, text: string): Requirement => ({ id, text, kind: "other", importance: "required", jdQuote: text });

test("lintJd excludes protected and proxy screens, keeps real requirements", () => {
  const out = lintJd([
    req("r1", "Male candidates only"),
    req("r2", "Age below 30"),
    req("r3", "Graduates from IIT/NIT only"),
    req("r4", "Attach a recent photograph"),
    req("r5", "3+ years of React experience"),
    req("r6", "Bachelor's degree in Computer Science or equivalent"),
    req("r7", "Must be unmarried"),
    req("r8", "Tier-1 college preferred")
  ]);
  const cat = Object.fromEntries(out.map((r) => [r.id, r.excluded?.category ?? null]));
  assert.deepEqual(cat, {
    r1: "gender",
    r2: "age",
    r3: "institution_prestige",
    r4: "appearance",
    r5: null,
    r6: null,
    r7: "marital_status",
    r8: "institution_prestige"
  });
});
