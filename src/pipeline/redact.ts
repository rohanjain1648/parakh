import type { RedactionReport } from "../types.ts";

/**
 * Identity-blind redaction. Runs before any model sees a CV.
 * Removes who the candidate is (name, contact, links, address, age/DOB, gender
 * and marital markers, family/religion/caste fields, photos) and where they
 * studied (institution names), while keeping what they can do (degree, field,
 * skills, roles, employers, dates, achievements).
 */

const INSTITUTION_ACRONYMS =
  /\b(?:IIT|IIIT|NIT|IIM|IISc|IISER|BITS(?:\s+Pilani)?|DTU|NSIT|NSUT|VIT|SRM|MIT|AIIMS|XLRI|ISB|JNU|AMU|BHU|LPU|KIIT|MAHE|NMIMS|SPJIMR|FMS)\b(?:[\s,-]+(?:[A-Z][a-z]+)(?:\s+[A-Z][a-z]+)?)?/g;
const INSTITUTION_WORDS = "(?:University|College|Institute|Institution|Academy|School|Vidyalaya|Vidyapeeth|Vidyapith|Polytechnic|Universit[a-z]+)";
const INSTITUTION_PHRASE = new RegExp(
  `(?:\\b(?:[A-Z][\\w.'\\u2019&-]*\\s+){0,6})${INSTITUTION_WORDS}\\b(?:\\s+(?:of|for)\\s+(?:[A-Z][\\w.&-]*(?:\\s+|$)){1,5})?(?:,\\s*[A-Z][a-z]+\\b)?`,
  "g"
);
const FIELD_WORDS = new Set(
  "in computer science engineering electronics electrical mechanical civil commerce arts information technology b.tech btech b.e be m.tech mtech bsc b.sc msc m.sc bca mca mba bachelor bachelors master masters degree diploma with honours honors".split(" ")
);

const EMAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g;
const URL = /\b(?:https?:\/\/|www\.)\S+|\b(?:linkedin\.com|github\.com|gitlab\.com|behance\.net|x\.com|twitter\.com|instagram\.com|facebook\.com)\/\S*/gi;
const PHONE = /(?:\+\d{1,3}[\s-]?)?(?:\(?\d{2,5}\)?[\s-]?){1,3}\d{3,5}/g;
const DOB = /\b(?:date\s+of\s+birth|d\.?\s?o\.?\s?b\.?|born(?:\s+on)?)\s*[:\-]?\s*[^\n|]*/gi;
const AGE = /\bage\s*[:\-]?\s*\d{2}\b(?:\s*(?:years|yrs))?|\b\d{2}\s*(?:years|yrs)\s*old\b/gi;
const LABELLED = /\b(?:gender|sex|marital\s+status|nationality|religion|caste|category|father'?s?\s+name|mother'?s?\s+name|husband'?s?\s+name|spouse(?:'s)?\s+name|passport(?:\s+no\.?)?|aadhaa?r(?:\s+no\.?)?|pan(?:\s+no\.?)?|blood\s+group|height|weight|address|permanent\s+address|current\s+address)(?:\s*:\s*|\s+[-\u2013]\s+)[^\n|]*/gi;
const GENDER_WORDS = /\b(?:male|female|transgender|non-binary|woman|women|man|men|girls?|boys?|mr|mrs|ms|miss|he|she|him|his|her|hers|himself|herself|married|unmarried|divorced|widowed|widow)\b\.?/gi;
const PHOTO = /^.*\b(?:photo(?:graph)?|passport[- ]size|\[image\]|<img)\b.*$/gim;
const PINCODE = /\b[1-9]\d{2}\s?\d{3}\b/g;

const HEADING = /^(?:resume|curriculum vitae|cv|profile|summary|objective|contact|education|experience|skills|projects)\b/i;

function guessName(text: string): string | null {
  const labelled = text.match(/^\s*(?:name|full name|candidate name)\s*[:\-]\s*(.+)$/im);
  if (labelled) return labelled[1].trim();
  const leading = text.match(/^\s*((?:[A-Z][a-zA-Z'.-]+\s+){1,3}[A-Z][a-zA-Z'.-]+)(?=\s+(?:[\w.+-]+@|\+?\d|\[|\||,))/);
  if (leading && !HEADING.test(leading[1])) return leading[1];
  for (const raw of text.split(/\r?\n/).slice(0, 5)) {
    const line = raw.replace(/[|,].*$/, "").trim();
    if (!line) continue;
    if (HEADING.test(line)) continue;
    if (/^(?:[A-Z][a-zA-Z'.-]+)(?:\s+[A-Z][a-zA-Z'.-]+){0,3}$/.test(line) && !/\d/.test(line) && line.length <= 40) return line;
    if (/^[A-Z][A-Z'.-]+(?:\s+[A-Z][A-Z'.-]+){1,3}$/.test(line) && line.length <= 40) return line;
    return null;
  }
  return null;
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function trimFieldWords(phrase: string): string {
  const words = phrase.trim().split(/\s+/);
  while (words.length > 1 && FIELD_WORDS.has(words[0].toLowerCase().replace(/[,.]$/, ""))) words.shift();
  return words.join(" ");
}

export function redact(cv: string): RedactionReport {
  let text = String(cv ?? "").replace(/\r\n?/g, "\n");
  const counts = new Map<string, number>();
  const secrets = new Set<string>();
  const bump = (category: string, n = 1) => counts.set(category, (counts.get(category) ?? 0) + n);

  const replace = (re: RegExp, category: string, token: string, keep?: (m: string) => boolean) => {
    text = text.replace(re, (m) => {
      if (keep && keep(m)) return m;
      bump(category);
      const value = m.trim();
      if (value.length >= 3) secrets.add(value);
      return token;
    });
  };

  replace(EMAIL, "email", "[EMAIL]");
  replace(URL, "link", "[LINK]");

  const name = guessName(text);
  if (name) {
    const parts = name
      .replace(/^(?:mr|mrs|ms|miss|dr)\.?\s+/i, "")
      .split(/\s+/)
      .filter((p) => p.replace(/\W/g, "").length >= 3);
    secrets.add(name);
    for (const part of [name, ...parts]) {
      const re = new RegExp(`\\b${escapeRe(part)}\\b`, "gi");
      const before = text;
      text = text.replace(re, "[NAME]");
      if (before !== text) {
        bump("name");
        secrets.add(part);
      }
    }
    text = text.replace(/\[NAME\](?:\s+\[NAME\])+/g, "[NAME]");
  }

  replace(PHOTO, "photo", "[PHOTO REMOVED]");
  replace(DOB, "date_of_birth", "[DOB]");
  replace(AGE, "age", "[AGE]");
  replace(LABELLED, "personal_field", "[PERSONAL DETAIL]");
  replace(PHONE, "phone", "[PHONE]", (m) => m.replace(/\D/g, "").length < 10);

  // Institutions: acronyms first, then "X University" / "Institute of Y" phrases.
  replace(INSTITUTION_ACRONYMS, "institution", "[INSTITUTION]");
  text = text.replace(INSTITUTION_PHRASE, (m) => {
    const lead = m.match(/^\s*/)?.[0] ?? "";
    const trimmed = trimFieldWords(m);
    const prefix = m.trim().slice(0, m.trim().length - trimmed.length);
    bump("institution");
    if (trimmed.length >= 3) secrets.add(trimmed.replace(/,\s*$/, ""));
    return `${lead}${prefix}[INSTITUTION]`;
  });

  replace(PINCODE, "pincode", "[PIN]", (m) => /\b(19|20)\d{2}\b/.test(m) && m.length === 4);
  replace(GENDER_WORDS, "gender_or_marital_marker", "[REDACTED]");

  text = text.replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim();

  return {
    text,
    removed: [...counts.entries()].map(([category, count]) => ({ category, count })).sort((a, b) => b.count - a.count),
    secrets: [...secrets].filter((s) => s.replace(/\W/g, "").length >= 3)
  };
}
