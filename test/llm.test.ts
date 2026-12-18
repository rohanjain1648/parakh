import { test } from "node:test";
import assert from "node:assert/strict";
import { parseJsonLoose } from "../src/llm/json.ts";
import { createLLM } from "../src/llm/client.ts";
import { containsQuote, normalize } from "../src/pipeline/text.ts";

test("parseJsonLoose handles fences and trailing prose", () => {
  assert.deepEqual(parseJsonLoose('```json\n{"a":1}\n```'), { a: 1 });
  assert.deepEqual(parseJsonLoose('Here you go: {"a":[1,2]} hope that helps'), { a: [1, 2] });
  assert.throws(() => parseJsonLoose("no json here"));
});

test("createLLM picks mock by default and validates providers", () => {
  assert.equal(createLLM({}).name, "mock");
  assert.equal(createLLM({ LLM_PROVIDER: "mock" }).name, "mock");
  assert.throws(() => createLLM({ LLM_PROVIDER: "nope" }), /Unknown LLM_PROVIDER/);
  assert.throws(() => createLLM({ LLM_PROVIDER: "groq" }), /GROQ_API_KEY/);
  assert.equal(createLLM({ LLM_PROVIDER: "groq", GROQ_API_KEY: "x" }).name, "groq:llama-3.3-70b-versatile");
});

test("containsQuote ignores case, whitespace and punctuation but not content", () => {
  const cv = "Built REST APIs in Node.js and   PostgreSQL for 2M users.";
  assert.ok(containsQuote(cv, "built rest apis in node.js and postgresql"));
  assert.ok(containsQuote(cv, "Built REST APIs in Node.js and PostgreSQL for 2M users"));
  assert.ok(!containsQuote(cv, "Built GraphQL APIs in Node.js"));
  assert.ok(!containsQuote(cv, ""));
  assert.equal(normalize("“Hello”—World!"), "hello-world");
});
