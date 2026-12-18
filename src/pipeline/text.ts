/** Lowercase, unify quotes/dashes, drop punctuation, collapse whitespace. */
export function normalize(s: string): string {
  return String(s ?? "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\u2018\u2019\u201c\u201d`"']/g, "")
    .replace(/[\u2013\u2014]/g, "-")
    .replace(/[^\p{L}\p{N}+#.%-]+/gu, " ")
    .replace(/(?<!\d)\.|\.(?!\d)/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * True when `quote` occurs contiguously in `haystack`, ignoring case, whitespace
 * and punctuation. Ellipses in the quote ("a ... b") are not allowed: a quote is
 * one passage, exactly as in Hulchul's grounded_requirements contract.
 */
export function containsQuote(haystack: string, quote: string | null | undefined): boolean {
  if (!quote) return false;
  const q = normalize(quote);
  if (q.length < 3) return false;
  return normalize(haystack).includes(q);
}

const STOP = new Set(
  (
    "a an and or the of in on at to for with by from as is are be been being this that these those you your we our " +
    "their they it its will would should must can could may might have has had do does did not no yes than then " +
    "experience experienced knowledge understanding strong good excellent working work ability able skills skill " +
    "proficiency proficient familiarity familiar hands-on solid deep plus etc using use used least minimum years year " +
    "required preferred nice bonus another any including such like other related relevant similar candidates candidate role"
  ).split(/\s+/)
);

/** Content words of a requirement, used for keyword search by the mock and the redactor. */
export function keywords(s: string): string[] {
  return [...new Set(normalize(s).split(" ").filter((w) => w.length >= 2 && !STOP.has(w) && !/^\d+\+?$/.test(w)))];
}

/** Split text into candidate quote units: lines, then sentences inside long lines. */
export function quoteUnits(text: string): string[] {
  return String(text ?? "")
    .split(/\r?\n/)
    .flatMap((line) => (line.length > 220 ? line.split(/(?<=[.;])\s+/) : [line]))
    .map((l) => l.replace(/^[\s\-*\u2022\u25cf>\d.)]+/, "").trim())
    .filter((l) => l.length >= 3);
}
