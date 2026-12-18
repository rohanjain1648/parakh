import type { LLM } from "../llm/client.ts";
import type { Importance, Requirement, RequirementKind } from "../types.ts";
import { EXTRACT_SYSTEM, extractUser } from "../prompts.ts";
import { containsQuote } from "./text.ts";

const KINDS = new Set<RequirementKind>(["skill", "experience", "education", "certification", "language", "other"]);

export interface ExtractionResult {
  requirements: Requirement[];
  dropped: { text: string; reason: string }[];
}

/**
 * Ask the model for requirements, then keep only those whose quote really is in
 * the job description. An invented requirement cannot survive this check.
 */
export async function extractRequirements(llm: LLM, jd: string): Promise<ExtractionResult> {
  const raw = (await llm.completeJson({
    task: "extract_requirements",
    system: EXTRACT_SYSTEM,
    user: extractUser(jd),
    input: { jd }
  })) as { requirements?: unknown };
  const items = Array.isArray(raw?.requirements) ? raw.requirements : [];
  const requirements: Requirement[] = [];
  const dropped: ExtractionResult["dropped"] = [];
  const seen = new Set<string>();
  for (const item of items as Record<string, unknown>[]) {
    const text = String(item?.text ?? "").trim();
    const jdQuote = String(item?.jd_quote ?? "").trim();
    if (!text) continue;
    if (!containsQuote(jd, jdQuote)) {
      dropped.push({ text, reason: "ungrounded_jd_quote" });
      continue;
    }
    const key = text.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const kind = KINDS.has(item.kind as RequirementKind) ? (item.kind as RequirementKind) : "other";
    const importance: Importance = item.importance === "required" ? "required" : "preferred";
    requirements.push({ id: `r${requirements.length + 1}`, text, kind, importance, jdQuote });
  }
  return { requirements, dropped };
}
