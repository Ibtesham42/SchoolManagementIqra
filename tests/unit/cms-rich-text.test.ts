import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { isSafeHref, parseInline, parseRichText, richTextToPlain, RICH_TEXT_MAX } from "@/lib/rich-text";
import { RichText } from "@/components/public/rich-text";
import { isGoogleMapsEmbedUrl, isPermutation, isPubliclyVisible, moveItem, nextSortOrder, slugify, SLUG_RE } from "@/modules/cms/cms.rules";
import { parseSectionContent, SECTION_TYPES, sectionFileIds } from "@/modules/cms/sections";

/** Phase 8B-M1 — CMS text markup (the roadmap's "sanitizer" tests, P8-O1), rules and section schemas. */

const html = (text: string) => renderToStaticMarkup(createElement(RichText, { text }));

describe("rich text — nothing executable survives", () => {
  it.each([
    "<script>alert(1)</script>",
    '<img src=x onerror="alert(1)">',
    '<a href="javascript:alert(1)">x</a>',
    "<iframe src=https://evil.example></iframe>",
    "<svg onload=alert(1)>",
    '"><style>body{display:none}</style>',
  ])("renders %s as inert text", (input) => {
    const out = html(input);
    expect(out).not.toMatch(/<(script|img|iframe|svg|style|a)\b/i);
    expect(out).not.toMatch(/<[^>]*\son\w+=/i); // no event-handler attribute inside any real tag (escaped text is inert)
    expect(out).toContain("&lt;");
  });

  it.each(["javascript:alert(1)", "JaVaScRiPt:alert(1)", "data:text/html,<b>x</b>", "vbscript:x", "http://plain.example", "//evil.example", "/\\evil.example", "https://user:pw@evil.example", "java\tscript:x", "https://x.org/a b"])(
    "drops a link to %s but keeps its words",
    (target) => {
      const out = html(`[click me](${target})`);
      expect(out).not.toContain("<a");
      expect(out).toContain("click me");
    },
  );

  it("keeps https, mailto, tel and same-site links; external ones get rel noopener", () => {
    const out = html("[Board](https://example.org/x) [Mail](mailto:office@example.org) [Call](tel:+91-00000-00000) [About](/about)");
    expect(out).toContain('href="https://example.org/x" rel="noopener noreferrer nofollow"');
    expect(out).toContain('href="mailto:office@example.org"');
    expect(out).toContain('href="tel:+91-00000-00000"');
    expect(out).toContain('href="/about"');
  });

  it("isSafeHref table", () => {
    expect(["/", "/about", "/a?b=1#c", "https://example.org", "mailto:a@b.c", "tel:+911234567"].every(isSafeHref)).toBe(true);
    expect(["", "about", "ftp://x", "https://", "tel:abc", "mailto:", "/" + "a".repeat(600), "https://x.org/\u0000"].some(isSafeHref)).toBe(false);
  });
});

describe("rich text — grammar", () => {
  it("headings, lists, paragraphs with line breaks", () => {
    const b = parseRichText("## Admissions\n\nOpen now.\nCall us.\n\n- Form\n- Fee\n\n1. Apply\n2. Visit\n\n### Note");
    expect(b.map((x) => x.t)).toEqual(["h2", "p", "ul", "ol", "h3"]);
    expect(html("Line one\nLine two")).toBe('<div class="grid max-w-prose grid-cols-1 gap-4 text-[1.0625rem] leading-relaxed break-words"><p>Line one<br/>Line two</p></div>');
  });

  it("bold, italic, escapes; unclosed markers stay literal", () => {
    expect(parseInline("**bold** and *it* \\*not\\*")).toEqual([
      { t: "strong", c: [{ t: "text", v: "bold" }] },
      { t: "text", v: " and " },
      { t: "em", c: [{ t: "text", v: "it" }] },
      { t: "text", v: " *not*" },
    ]);
    expect(parseInline("2 * 3 = 6 and **open")).toEqual([{ t: "text", v: "2 * 3 = 6 and **open" }]);
  });

  it("no link inside a link; bounded input", () => {
    const b = parseInline("[a [b](https://x.org) c](https://y.org)");
    expect(JSON.stringify(b).match(/"t":"link"/g)?.length ?? 0).toBeLessThanOrEqual(1);
    const big = "x".repeat(RICH_TEXT_MAX + 5000);
    expect(richTextToPlain(big).length).toBe(RICH_TEXT_MAX);
  });

  it("plain text for snippets", () => {
    expect(richTextToPlain("## Hi\n\n**Bold** [link](/x)\n\n- a\n- b")).toBe("Hi Bold link a b");
  });

  it("empty input renders nothing", () => {
    expect(html("   \n\n  ")).toBe("");
  });
});

describe("CMS rules", () => {
  const now = new Date("2026-12-16T10:00:00Z");
  it("publicly visible only when published, started, not expired, not deleted", () => {
    const base = { status: "PUBLISHED", publishAt: new Date("2026-12-01T00:00:00Z"), expiresAt: null, deletedAt: null };
    expect(isPubliclyVisible(base, now)).toBe(true);
    expect(isPubliclyVisible({ ...base, status: "DRAFT" }, now)).toBe(false);
    expect(isPubliclyVisible({ ...base, status: "ARCHIVED" }, now)).toBe(false);
    expect(isPubliclyVisible({ ...base, publishAt: null }, now)).toBe(false);
    expect(isPubliclyVisible({ ...base, publishAt: new Date("2026-12-17T00:00:00Z") }, now)).toBe(false); // scheduled
    expect(isPubliclyVisible({ ...base, expiresAt: now }, now)).toBe(false);
    expect(isPubliclyVisible({ ...base, deletedAt: now }, now)).toBe(false);
  });

  it("Google Maps embed URLs only", () => {
    expect(isGoogleMapsEmbedUrl("https://www.google.com/maps/embed?pb=!1m18!1m12")).toBe(true);
    for (const bad of ["http://www.google.com/maps/embed?pb=1", "https://google.com/maps/embed?pb=1", "https://www.google.com.evil.example/maps/embed", "https://www.google.com/maps/place/x", "https://www.google.com:8443/maps/embed", "https://u@www.google.com/maps/embed", "javascript:alert(1)", "not a url"])
      expect(isGoogleMapsEmbedUrl(bad)).toBe(false);
  });

  it("slugs match the database CHECK", () => {
    for (const t of ["Annual Day 2026!", "  Fees & Forms  ", "Ünïcödé — test", "!!!", "a".repeat(200)]) expect(slugify(t)).toMatch(SLUG_RE);
    expect(slugify("Annual Day 2026!")).toBe("annual-day-2026");
    expect(slugify("a".repeat(200)).length).toBeLessThanOrEqual(80);
  });

  it("ordering helpers", () => {
    expect(nextSortOrder([])).toBe(0);
    expect(nextSortOrder([{ sortOrder: 0 }, { sortOrder: 4 }])).toBe(5);
    expect(moveItem(["a", "b", "c"], "b", "up")).toEqual(["b", "a", "c"]);
    expect(moveItem(["a", "b", "c"], "c", "down")).toEqual(["a", "b", "c"]);
    expect(moveItem(["a", "b"], "z", "up")).toEqual(["a", "b"]);
    expect(isPermutation(["b", "a"], ["a", "b"])).toBe(true);
    expect(isPermutation(["a", "a"], ["a", "b"])).toBe(false);
    expect(isPermutation(["a"], ["a", "b"])).toBe(false);
    expect(isPermutation(["a", "c"], ["a", "b"])).toBe(false);
  });
});

describe("section schemas", () => {
  it("every type has a schema that rejects unknown keys", () => {
    for (const t of SECTION_TYPES) expect(parseSectionContent(t, { extra: 1 }).success).toBe(false);
    expect(parseSectionContent("nope", {}).success).toBe(false);
  });
  it("valid content per type", () => {
    expect(parseSectionContent("hero", { heading: "Welcome", cta: { label: "Admissions", href: "/admissions" } }).success).toBe(true);
    expect(parseSectionContent("rich_text", { body: "Hello" }).success).toBe(true);
    expect(parseSectionContent("highlights", { items: [{ title: "Labs", text: "Science labs" }] }).success).toBe(true);
    expect(parseSectionContent("latest_posts", { kind: "NOTICE", count: 3 }).success).toBe(true);
    expect(parseSectionContent("contact_details", { showMap: true }).success).toBe(true);
  });
  it("unsafe button links, image without alt text, oversized lists are refused", () => {
    expect(parseSectionContent("hero", { heading: "x", cta: { label: "Go", href: "javascript:alert(1)" } }).success).toBe(false);
    expect(parseSectionContent("call_to_action", { heading: "x", cta: { label: "Go", href: "//evil.example" } }).success).toBe(false);
    expect(parseSectionContent("hero", { heading: "x", imageFileId: "f1" }).success).toBe(false);
    expect(parseSectionContent("highlights", { items: Array.from({ length: 9 }, () => ({ title: "a", text: "b" })) }).success).toBe(false);
    expect(parseSectionContent("latest_posts", { kind: "NOTICE", count: 50 }).success).toBe(false);
  });
  it("hero image ids are reported for the PUBLIC-file check", () => {
    expect(sectionFileIds("hero", { heading: "x", imageFileId: "f1", imageAlt: "Campus" })).toEqual(["f1"]);
    expect(sectionFileIds("rich_text", { body: "x" })).toEqual([]);
  });
});

describe("8C security review L-3: pathological lines parse in linear time, output unchanged", () => {
  const plain = (line: string) => parseInline(line).map((n) => (n.t === "text" ? n.v : "")).join("");
  it.each([["[".repeat(20_000)], ["[a](".repeat(5_000)], ["a **b".slice(0, 4) + "x[".repeat(10_000)], ["*".repeat(1) + "a[".repeat(10_000)]])(
    "a 20k-character line of unmatched openers stays fast and literal (%#)",
    (line) => {
      const t = performance.now();
      expect(plain(line)).toBe(line);
      expect(performance.now() - t).toBeLessThan(500);
    },
  );

  it("many paired markers are still parsed (and fast)", () => {
    const t = performance.now();
    const out = parseInline("*a*b".repeat(5_000));
    expect(performance.now() - t).toBeLessThan(500);
    expect(out.filter((n) => n.t === "em")).toHaveLength(5_000);
  });

  it("markup after an unmatched opener on the same line still renders", () => {
    expect(parseInline("a [ b **bold** and *em*")).toEqual([
      { t: "text", v: "a [ b " },
      { t: "strong", c: [{ t: "text", v: "bold" }] },
      { t: "text", v: " and " },
      { t: "em", c: [{ t: "text", v: "em" }] },
    ]);
  });
});
