import { normalize } from "./text.ts";

export class PiiLeakError extends Error {
  constructor(readonly leaks: string[]) {
    super(`Blocked model call: prompt still contains ${leaks.length} protected value(s) (${leaks.map((l) => l.slice(0, 2) + "…").join(", ")})`);
    this.name = "PiiLeakError";
  }
}

const MARKERS: [string, RegExp][] = [
  ["email", /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/],
  ["phone", /(?:\+\d{1,3}[\s-]?)?\d{5}[\s-]?\d{5}\b/],
  ["date_of_birth", /\b(?:date of birth|d\.o\.b)\b/i],
  ["gender_field", /\bgender\s*[:\-]/i]
];

/**
 * Last line of defence before any model call: refuse to send a prompt that
 * still contains a value the redactor removed, or an obvious identity marker.
 * Fails closed: the caller gets an error, the model gets nothing.
 */
export function guardPrompt(prompt: string, secrets: string[]): void {
  const haystack = ` ${normalize(prompt)} `;
  const leaks: string[] = [];
  for (const s of secrets) {
    const n = normalize(s);
    if (n.length >= 3 && haystack.includes(` ${n} `)) leaks.push(s);
  }
  for (const [label, re] of MARKERS) if (re.test(prompt)) leaks.push(label);
  if (leaks.length) throw new PiiLeakError(leaks);
}
