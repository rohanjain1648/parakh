/** Parse a model reply that should be JSON but may carry fences or prose around it. */
export function parseJsonLoose(text: string): unknown {
  const trimmed = String(text ?? "").trim();
  const unfenced = trimmed.replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/i, "").trim();
  try {
    return JSON.parse(unfenced);
  } catch {
    // fall through to bracket scan
  }
  const starts = ["{", "["]
    .map((ch) => unfenced.indexOf(ch))
    .filter((i) => i >= 0);
  if (!starts.length) throw new SyntaxError("No JSON object found in model output");
  const start = Math.min(...starts);
  const close = unfenced[start] === "{" ? "}" : "]";
  const end = unfenced.lastIndexOf(close);
  if (end <= start) throw new SyntaxError("Unterminated JSON in model output");
  return JSON.parse(unfenced.slice(start, end + 1));
}
