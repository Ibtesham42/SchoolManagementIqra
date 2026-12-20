/**
 * Phase 8B-M1 (PHASE_8_PLAN §2.4, P8-O1) — restricted text markup for public CMS content.
 *
 * No HTML is ever stored or rendered: the text is parsed into this small tree and rendered to React elements, so there
 * is no `dangerouslySetInnerHTML` and nothing to sanitize. Anything not in the grammar is literal text (a `<script>`
 * stays the characters "<script>"). Links are kept only for https:, mailto:, tel: or same-site paths; any other target
 * keeps its text and drops the link.
 *
 * Grammar (blocks are separated by blank lines):
 *   "## Heading" / "### Heading"        "- item" lines → bullet list        "1. item" lines → numbered list
 *   anything else → paragraph (single line breaks kept)
 *   inline: **bold**, *italic*, [text](url), backslash escapes the next character
 */
export type Inline = { t: "text"; v: string } | { t: "br" } | { t: "strong"; c: Inline[] } | { t: "em"; c: Inline[] } | { t: "link"; href: string; external: boolean; c: Inline[] };
export type Block = { t: "p"; c: Inline[] } | { t: "h2"; c: Inline[] } | { t: "h3"; c: Inline[] } | { t: "ul"; items: Inline[][] } | { t: "ol"; items: Inline[][] };

export const RICH_TEXT_MAX = 20_000;
const MAX_BLOCKS = 500;

/**
 * A link target that is safe on a public page: https:, mailto:, tel:, or a same-site path ("/about", "/", "/a?b#c").
 * Never javascript:, data:, http:, protocol-relative "//host" or "/\host" (browsers treat "\" as "/"), and never
 * control characters or whitespace inside the URL.
 */
export function isSafeHref(href: string): boolean {
  if (href.length === 0 || href.length > 500) return false;
  if (/[\s\u0000-\u001f\u007f]/.test(href)) return false;
  if (href.startsWith("/")) return href.length === 1 || (href[1] !== "/" && href[1] !== "\\");
  const lower = href.toLowerCase();
  if (lower.startsWith("mailto:")) return href.length > 7;
  if (lower.startsWith("tel:")) return /^tel:\+?[0-9()\-.]{3,30}$/i.test(href);
  if (!lower.startsWith("https://")) return false;
  try {
    const u = new URL(href);
    return u.protocol === "https:" && u.hostname.length > 0 && !u.username && !u.password;
  } catch {
    return false;
  }
}

export function parseRichText(input: string): Block[] {
  const text = input.slice(0, RICH_TEXT_MAX).replace(/\r\n?/g, "\n");
  const blocks: Block[] = [];
  for (const chunk of text.split(/\n[ \t]*\n+/)) {
    if (blocks.length >= MAX_BLOCKS) break;
    const lines = chunk.split("\n").filter((l) => l.trim() !== "");
    if (lines.length === 0) continue;
    const first = lines[0]!;
    if (lines.length === 1 && /^###\s+\S/.test(first)) blocks.push({ t: "h3", c: parseInline(first.replace(/^###\s+/, "")) });
    else if (lines.length === 1 && /^##\s+\S/.test(first)) blocks.push({ t: "h2", c: parseInline(first.replace(/^##\s+/, "")) });
    else if (lines.every((l) => /^\s*[-*]\s+\S/.test(l))) blocks.push({ t: "ul", items: lines.map((l) => parseInline(l.replace(/^\s*[-*]\s+/, ""))) });
    else if (lines.every((l) => /^\s*\d{1,3}[.)]\s+\S/.test(l))) blocks.push({ t: "ol", items: lines.map((l) => parseInline(l.replace(/^\s*\d{1,3}[.)]\s+/, ""))) });
    else {
      const c: Inline[] = [];
      lines.forEach((l, i) => {
        if (i > 0) c.push({ t: "br" });
        c.push(...parseInline(l.trim()));
      });
      blocks.push({ t: "p", c });
    }
  }
  return blocks;
}

type Ctx = { inLink: boolean; inStrong: boolean; inEm: boolean };

export function parseInline(s: string, ctx: Ctx = { inLink: false, inStrong: false, inEm: false }): Inline[] {
  const out: Inline[] = [];
  let buf = "";
  const flush = () => {
    if (buf) out.push({ t: "text", v: buf });
    buf = "";
  };
  // 8C security review L-3: once a closer is known to be missing from here to the end, later searches for it (always
  // over a shorter suffix) can't succeed, so they are skipped — the parse stays linear in the line length.
  const missing = { bracket: false, paren: false, strong: false, em: false };
  let i = 0;
  while (i < s.length) {
    const ch = s[i]!;
    if (ch === "\\" && i + 1 < s.length) {
      buf += s[i + 1];
      i += 2;
      continue;
    }
    if (!ctx.inLink && ch === "[" && !missing.bracket) {
      const close = findClosing(s, i + 1, "]");
      if (close < 0) missing.bracket = true;
      if (close > i + 1 && s[close + 1] === "(" && !missing.paren) {
        const end = s.indexOf(")", close + 2);
        if (end < 0) missing.paren = true;
        if (end > close + 2) {
          const label = s.slice(i + 1, close);
          const href = s.slice(close + 2, end).trim();
          flush();
          const c = parseInline(label, { ...ctx, inLink: true });
          if (isSafeHref(href)) out.push({ t: "link", href, external: !href.startsWith("/"), c });
          else out.push(...c); // unsafe target: keep the words, drop the link
          i = end + 1;
          continue;
        }
      }
    }
    if (!ctx.inStrong && !missing.strong && s.startsWith("**", i)) {
      const end = s.indexOf("**", i + 2);
      if (end < 0) missing.strong = true;
      if (end > i + 2) {
        flush();
        out.push({ t: "strong", c: parseInline(s.slice(i + 2, end), { ...ctx, inStrong: true }) });
        i = end + 2;
        continue;
      }
    }
    if (!ctx.inEm && !missing.em && ch === "*" && s[i + 1] !== "*" && s[i + 1] !== " ") {
      const end = findClosing(s, i + 1, "*");
      if (end < 0) missing.em = true;
      if (end > i + 1 && s[end - 1] !== " ") {
        flush();
        out.push({ t: "em", c: parseInline(s.slice(i + 1, end), { ...ctx, inEm: true }) });
        i = end + 1;
        continue;
      }
    }
    buf += ch;
    i++;
  }
  flush();
  return out;
}

function findClosing(s: string, from: number, ch: string): number {
  for (let j = from; j < s.length; j++) {
    if (s[j] === "\\") j++;
    else if (s[j] === ch) return j;
  }
  return -1;
}

/** Plain text of a document (search snippets, meta descriptions, length checks). */
export function richTextToPlain(input: string): string {
  const inl = (c: Inline[]): string => c.map((n) => (n.t === "text" ? n.v : n.t === "br" ? " " : "c" in n ? inl(n.c) : "")).join("");
  return parseRichText(input)
    .map((b) => (b.t === "ul" || b.t === "ol" ? b.items.map(inl).join(" ") : inl(b.c)))
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
}
