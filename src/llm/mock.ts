import type { LLM, LlmRequest } from "./client.ts";
import { keywords, normalize, quoteUnits } from "../pipeline/text.ts";

/**
 * Keyless, deterministic stand-in for a model. It follows the same output
 * contracts as the live prompts, so the whole pipeline (including the grounding
 * checks, verifier and approval gate) runs without an API key. It is a
 * heuristic, not a model: use a real provider for real screening.
 */

const SYNONYMS: Record<string, string[]> = {
  javascript: ["js", "ecmascript"],
  typescript: ["ts"],
  postgresql: ["postgres", "psql"],
  kubernetes: ["k8s"],
  "node.js": ["nodejs", "node"],
  react: ["reactjs", "react.js"],
  aws: ["amazon web services"],
  gcp: ["google cloud"],
  "machine learning": ["ml"],
  sql: ["mysql", "postgresql", "postgres", "sqlite"],
  python: ["py"],
  communication: ["communicated", "presented", "stakeholder"]
};

function expand(term: string): string[] {
  const out = new Set([term]);
  for (const [canon, alts] of Object.entries(SYNONYMS)) {
    if (canon === term || alts.includes(term)) {
      out.add(canon);
      alts.forEach((a) => out.add(a));
    }
  }
  return [...out];
}

function hasTerm(line: string, term: string): boolean {
  const n = ` ${normalize(line)} `;
  return expand(term).some((t) => n.includes(` ${normalize(t)} `));
}

function kindOf(text: string): string {
  const t = text.toLowerCase();
  if (/\d+\s*\+?\s*(?:-\s*\d+\s*)?years?/.test(t)) return "experience";
  if (/\b(degree|bachelor|master|b\.?tech|b\.?e\b|m\.?tech|mba|graduate|phd|diploma)/.test(t)) return "education";
  if (/certif/.test(t)) return "certification";
  if (/\b(english|hindi|fluent|language)\b/.test(t)) return "language";
  return "skill";
}

function extractRequirements(jd: string) {
  const reqHead = /(require|must|qualif|what you.{0,3}ll need|what we.{0,3}re looking for|essential|you have|eligibility)/i;
  const prefHead = /(nice|preferred|bonus|good to have|plus|desirable|great if)/i;
  let section: "required" | "preferred" | null = null;
  const out: { text: string; kind: string; importance: string; jd_quote: string }[] = [];
  for (const raw of String(jd).split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const bullet = /^([-*\u2022\u25cf]|\d+[.)])\s+/.test(line);
    if (!bullet) {
      if (line.length < 80 && prefHead.test(line)) section = "preferred";
      else if (line.length < 80 && reqHead.test(line)) section = "required";
      else if (line.length < 60 && /:$/.test(line)) section = null;
      continue;
    }
    if (!section) continue;
    const text = line.replace(/^([-*\u2022\u25cf]|\d+[.)])\s+/, "").trim();
    out.push({ text, kind: kindOf(text), importance: section, jd_quote: text });
  }
  return { requirements: out };
}

function cvYears(cv: string, domain: string[]): { years: number; quote: string; inDomain: boolean } | null {
  let best: { years: number; quote: string; inDomain: boolean } | null = null;
  for (const unit of quoteUnits(cv)) {
    const m = unit.match(/(\d+(?:\.\d+)?)\s*\+?\s*years?/i);
    if (m && /experience|engineer|developer|work|professional/i.test(unit)) {
      const years = Number(m[1]);
      const inDomain = domain.length === 0 || domain.some((t) => hasTerm(unit, t));
      const better = !best || (inDomain && !best.inDomain) || (inDomain === best.inDomain && years > best.years);
      if (better) best = { years, quote: unit, inDomain };
    }
  }
  return best;
}

const GENERIC_EXPERIENCE = new Set(["professional", "development", "industry", "hands-on", "total", "overall", "commercial"]);

interface MockReq {
  id: string;
  text: string;
  kind: string;
}

function assessOne(cv: string, r: MockReq) {
  const units = quoteUnits(cv);
  if (r.kind === "experience") {
    const need = r.text.match(/(\d+(?:\.\d+)?)\s*\+?\s*(?:-\s*\d+\s*)?years?/i);
    const domain = keywords(r.text).filter((k) => !GENERIC_EXPERIENCE.has(k));
    const have = cvYears(cv, domain);
    if (need && have && !have.inDomain) {
      return {
        requirement_id: r.id,
        status: "not_met",
        cv_quote: have.quote,
        reasoning: `The CV's stated experience is not in ${domain.join(", ")}.`
      };
    }
    if (need && have) {
      const ok = have.years >= Number(need[1]);
      return {
        requirement_id: r.id,
        status: ok ? "met" : "not_met",
        cv_quote: have.quote,
        reasoning: `CV states ${have.years} years; the job asks for ${need[1]}+.`
      };
    }
    if (need && !have) {
      return { requirement_id: r.id, status: "unclear", cv_quote: null, reasoning: "The CV does not state total years of experience." };
    }
  }
  if (r.kind === "education") {
    const edu = units.find((u) => /\b(b\.?\s?tech|b\.?e\b|bachelor|b\.?sc|bca|m\.?tech|master|mca|degree|diploma)/i.test(u));
    if (!edu) return { requirement_id: r.id, status: "unclear", cv_quote: null, reasoning: "No degree is listed in the CV." };
    const terms = keywords(r.text).filter((k) => !/degree|bachelor|bachelors|equivalent|field/.test(k));
    const ok = terms.length === 0 || terms.some((t) => hasTerm(edu, t));
    return {
      requirement_id: r.id,
      status: ok ? "met" : "unclear",
      cv_quote: edu,
      reasoning: ok ? "The listed degree matches." : "A degree is listed but its field is not clearly the one asked for."
    };
  }
  const terms = keywords(r.text);
  let bestUnit: string | null = null;
  let bestHits = 0;
  for (const u of units) {
    const hits = terms.filter((t) => hasTerm(u, t)).length;
    if (hits > bestHits) {
      bestHits = hits;
      bestUnit = u;
    }
  }
  const needed = Math.max(1, Math.ceil(terms.length / 2));
  if (bestUnit && bestHits >= needed) {
    return { requirement_id: r.id, status: "met", cv_quote: bestUnit, reasoning: `The CV mentions ${terms.filter((t) => hasTerm(bestUnit!, t)).join(", ")}.` };
  }
  if (bestUnit && bestHits > 0) {
    return { requirement_id: r.id, status: "unclear", cv_quote: bestUnit, reasoning: "Partly related evidence only; worth a question." };
  }
  return { requirement_id: r.id, status: "not_met", cv_quote: null, reasoning: `No mention of ${terms.slice(0, 3).join(", ") || r.text} anywhere in the CV.` };
}

export class MockLLM implements LLM {
  readonly name = "mock";
  async completeJson(req: LlmRequest): Promise<unknown> {
    const input = req.input as Record<string, unknown>;
    switch (req.task) {
      case "extract_requirements":
        return extractRequirements(String(input.jd ?? ""));
      case "assess": {
        const reqs = (input.requirements as MockReq[]) ?? [];
        return { verdicts: reqs.map((r) => assessOne(String(input.cv ?? ""), r)) };
      }
      case "verify_rejection": {
        const r = input.requirement as MockReq;
        const first = assessOne(String(input.cv ?? ""), r);
        return {
          agrees_not_met: first.status === "not_met",
          cv_quote: first.cv_quote,
          reasoning: first.status === "not_met" ? "Independent check found no evidence either." : "Found evidence on a second read."
        };
      }
      case "draft_message": {
        const kind = String(input.kind);
        const role = String(input.role ?? "the role");
        const reasons = (input.points as string[]) ?? [];
        const body =
          kind === "advance"
            ? `Thank you for applying for ${role}. Your experience matches what we need, in particular: ${reasons.join("; ")}. We would like to invite you to a first conversation. Please reply with times that suit you this week.`
            : kind === "needs_clarification"
              ? `Thank you for applying for ${role}. Before we decide, could you help us with a few points your CV did not cover?\n${reasons.map((q, i) => `${i + 1}. ${q}`).join("\n")}`
              : `Thank you for applying for ${role}. We will not move forward this time. The main reason: ${reasons.join("; ")}. This is based only on the job's stated requirements, and you are welcome to apply for future roles.`;
        return { subject: `Your application: ${role}`, body };
      }
    }
  }
}
