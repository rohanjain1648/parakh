import { test } from "node:test";
import assert from "node:assert/strict";
import { redact } from "../src/pipeline/redact.ts";
import { guardPrompt, PiiLeakError } from "../src/pipeline/guard.ts";

const CV = `Priya Sharma
priya.sharma@gmail.com | +91 98765 43210 | linkedin.com/in/priyasharma
Address: 14 MG Road, Indiranagar, Bengaluru 560038
Date of Birth: 12/03/1998
Age: 26
Gender: Female
Marital Status: Married
[image] passport-size photo

EDUCATION
B.Tech in Computer Science, IIT Bombay, 2016-2020
Class XII, St. Xavier's College, Mumbai
M.Tech coursework, Delhi University

EXPERIENCE
Software Engineer, Flipkart (2020 - 2024): 4 years of experience building React and Node.js services.
She led a team of 3 and shipped a pan-India checkout used by 2M users.`;

test("redacts identity, contact, age, gender, photo and institutions", () => {
  const r = redact(CV);
  for (const gone of [
    "Priya",
    "Sharma",
    "priya.sharma@gmail.com",
    "98765",
    "linkedin.com",
    "560038",
    "12/03/1998",
    "Age: 26",
    "Female",
    "Married",
    "photo",
    "IIT Bombay",
    "Xavier",
    "Delhi University",
    "She "
  ]) {
    assert.ok(!r.text.includes(gone), `should not contain "${gone}"\n---\n${r.text}`);
  }
  for (const kept of ["B.Tech in Computer Science", "Flipkart", "4 years of experience", "React", "Node.js", "2016-2020", "pan-India checkout"]) {
    assert.ok(r.text.includes(kept), `should keep "${kept}"\n---\n${r.text}`);
  }
  const cats = r.removed.map((x) => x.category);
  for (const c of ["name", "email", "phone", "institution", "date_of_birth", "age"]) assert.ok(cats.includes(c), `missing category ${c}`);
});

test("redacts unstructured cv", () => {
  const r = redact("RAHUL VERMA rahul@x.io 9876543210 I studied at Anna University and have 5 years of Python experience");
  assert.ok(!/rahul|verma|anna university|9876543210/i.test(r.text), r.text);
  assert.ok(r.text.includes("5 years of Python experience"));
});

test("guardPrompt blocks a removed value and obvious markers, passes clean text", () => {
  const r = redact(CV);
  assert.doesNotThrow(() => guardPrompt(`Assess this CV:\n${r.text}`, r.secrets));
  assert.throws(() => guardPrompt("Candidate Priya Sharma knows React", r.secrets), PiiLeakError);
  assert.throws(() => guardPrompt("reach me at a@b.com", []), PiiLeakError);
});
