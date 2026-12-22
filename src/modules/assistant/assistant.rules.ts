/** Phase 9-M1: pure rules for the assistant's knowledge (unit-tested; no I/O). */

export const CHUNK_TARGET = 900;
export const CHUNK_MAX = 1200;
export const MAX_CHUNKS = 60;

/**
 * Splits a published item into search passages: paragraphs are kept together up to ~CHUNK_TARGET characters; a
 * paragraph longer than CHUNK_MAX is cut at sentence ends (or hard-cut as a last resort). Every passage starts with the
 * item's title, so a passage found on its own still says what it is about. Stops at MAX_CHUNKS (an item that long should
 * be split by the school; the check is in the service).
 */
export function chunkKnowledge(title: string, body: string): string[] {
  const prefix = `${title.trim()}: `;
  const room = CHUNK_MAX - prefix.length;
  const pieces: string[] = [];
  for (const para of body.replace(/\r\n/g, "\n").split(/\n\s*\n/).map((p) => p.replace(/\s+/g, " ").trim()).filter(Boolean)) {
    if (para.length <= room) pieces.push(para);
    else {
      let rest = para;
      while (rest.length > room) {
        const window = rest.slice(0, room);
        const cut = Math.max(window.lastIndexOf(". "), window.lastIndexOf("? "), window.lastIndexOf("! "));
        const at = cut > room / 3 ? cut + 1 : (window.lastIndexOf(" ") > room / 3 ? window.lastIndexOf(" ") : room);
        pieces.push(rest.slice(0, at).trim());
        rest = rest.slice(at).trim();
      }
      if (rest) pieces.push(rest);
    }
  }
  const chunks: string[] = [];
  let current = "";
  for (const p of pieces) {
    if (current && current.length + 1 + p.length > CHUNK_TARGET - prefix.length) {
      chunks.push(prefix + current);
      current = p;
    } else current = current ? `${current}\n${p}` : p;
  }
  if (current) chunks.push(prefix + current);
  return chunks.slice(0, MAX_CHUNKS + 1);
}
