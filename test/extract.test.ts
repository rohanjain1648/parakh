import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { extractRequirements } from "../src/pipeline/extract.ts";
import { MockLLM } from "../src/llm/mock.ts";
import type { LLM } from "../src/llm/client.ts";

const JD = readFileSync(new URL("../samples/jd-backend.txt", import.meta.url), "utf8");

test("drops a requirement whose quote is not in the job description", async () => {
  const fake: LLM = {
    name: "fake",
    completeJson: async () => ({
      requirements: [
        { text: "Node.js", kind: "skill", importance: "required", jd_quote: "Strong Node.js and TypeScript" },
        { text: "Kubernetes", kind: "skill", importance: "required", jd_quote: "Deep Kubernetes expertise" },
        { text: "Kafka", kind: "skill", importance: "maybe", jd_quote: "Experience with Kafka or another message queue" }
      ]
    })
  };
  const r = await extractRequirements(fake, JD);
  assert.deepEqual(r.requirements.map((x) => x.text), ["Node.js", "Kafka"]);
  assert.equal(r.requirements[1].importance, "preferred", "unknown importance falls back to preferred, never required");
  assert.deepEqual(r.dropped, [{ text: "Kubernetes", reason: "ungrounded_jd_quote" }]);
});

test("mock extracts required and preferred sections", async () => {
  const r = await extractRequirements(new MockLLM(), JD);
  const req = r.requirements.filter((x) => x.importance === "required").map((x) => x.text);
  const pref = r.requirements.filter((x) => x.importance === "preferred").map((x) => x.text);
  assert.equal(req.length, 6);
  assert.equal(pref.length, 4);
  assert.ok(req.includes("Strong Node.js and TypeScript"));
  assert.equal(r.requirements.find((x) => x.text.startsWith("3+ years"))?.kind, "experience");
  assert.equal(r.requirements.find((x) => x.text.startsWith("Bachelor"))?.kind, "education");
});
