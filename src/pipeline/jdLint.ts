import type { Requirement } from "../types.ts";

/**
 * Fairness lint for the job description itself. A requirement that screens on
 * a protected or proxy attribute is shown to the recruiter, explained, and
 * excluded from assessment and scoring. The agent never enforces it.
 */
export const JD_LINT_RULES: { category: string; re: RegExp; reason: string }[] = [
  {
    category: "age",
    re: /\b(?:age[ds]?|years? (?:old|of age)|born (?:in|after|before)|young|youthful)\b/i,
    reason: "Screens on age. Age limits are not a job skill and can be age discrimination."
  },
  {
    category: "gender",
    re: /\b(?:male|female|men|women|ladies|gentlemen|girls?|boys?)\b/i,
    reason: "Screens on gender. Gender is not a job requirement."
  },
  {
    category: "marital_status",
    re: /\b(?:married|unmarried|marital|spouse)\b/i,
    reason: "Screens on marital status, which says nothing about ability to do the job."
  },
  {
    category: "institution_prestige",
    re: /\b(?:IITs?|NITs?|IIITs?|IIMs?|BITS|tier[- ]?(?:1|one|i)\b|top[- ](?:\d+\s+)?(?:colleges?|universit\w*|institut\w*|schools?|b-schools?)|premier (?:institut\w*|colleges?|universit\w*)|ivy league|reputed (?:colleges?|universit\w*|institut\w*))/i,
    reason: "Screens on college name or prestige, a proxy for background rather than skill. Parakh assesses the degree and the skills, not where they were earned."
  },
  {
    category: "appearance",
    re: /\b(?:photo(?:graph)?s?|pictures?|good[- ]looking|fair(?: complexion| skin)|complexion|height|weight|appearance|presentable personality)\b/i,
    reason: "Screens on appearance or asks for a photo. Photos enable bias and are removed before screening."
  },
  {
    category: "religion_caste_origin",
    re: /\b(?:religion|caste|hindu|muslim|christian|sikh|jain|native of|locals? only|mother tongue|nationality|nationals? only)\b/i,
    reason: "Screens on religion, caste, origin or nationality. If this is a legal work-authorisation need, state it as 'authorised to work in <country>'."
  },
  {
    category: "disability_health",
    re: /\b(?:physically fit|no disabilit\w*|able[- ]bodied|medically fit)\b/i,
    reason: "Screens on health or disability. State the actual job task instead."
  }
];

export function lintRequirement(text: string): { category: string; reason: string } | null {
  const hits = JD_LINT_RULES.filter((rule) => rule.re.test(text));
  if (!hits.length) return null;
  return { category: hits.map((h) => h.category).join(", "), reason: hits.map((h) => h.reason).join(" ") };
}

export function lintJd(requirements: Requirement[]): Requirement[] {
  return requirements.map((r) => {
    const hit = lintRequirement(`${r.text} ${r.jdQuote}`);
    return hit ? { ...r, excluded: { category: hit.category, reason: hit.reason } } : r;
  });
}
