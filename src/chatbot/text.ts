/** Text helpers shared by FAQ matching and retrieval ranking. Pure. */

const STOP = new Set(
  "a an and are as at be by can could do does for from has have how i if in is it its me my of on or our please school should tell the their there this to us was we what when where which who why will with would you your".split(" "),
);

/** Very light English stemming, enough for FAQ matching ("opening" ~ "open", "timings" ~ "timing"). */
function stem(t: string): string {
  if (t.length > 5 && t.endsWith("ing")) return t.slice(0, -3);
  if (t.length > 4 && t.endsWith("ies")) return `${t.slice(0, -3)}y`;
  if (t.length > 4 && t.endsWith("es") && /(?:ch|sh|x|ss)es$/.test(t)) return t.slice(0, -2);
  if (t.length > 3 && t.endsWith("s") && !t.endsWith("ss")) return t.slice(0, -1);
  return t;
}

/** Lower-case, lightly stemmed word tokens without punctuation and common stop words. */
export function tokens(text: string): string[] {
  return text
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length > 1 && !STOP.has(t))
    .map(stem);
}

/** Share of the question's distinct words found in the target (0 … 1). */
export function coverage(question: readonly string[], target: readonly string[]): number {
  const Q = new Set(question);
  const T = new Set(target);
  if (Q.size === 0) return 0;
  let hit = 0;
  for (const t of Q) if (T.has(t)) hit++;
  return hit / Q.size;
}
