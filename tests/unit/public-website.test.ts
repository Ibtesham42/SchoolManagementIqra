import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

/** Public website, second round (owner request 2026-12-24): search, page layouts, share previews, small photo copies. Offline. */
const h = vi.hoisted(() => ({ published: true }));
vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined }) }));
vi.mock("@/lib/auth/context", () => ({ getAuthContext: async () => null, clientIpHash: async () => "ip-test" }));
vi.mock("@/modules/cms/cms.public", async (orig) => ({ ...(await orig<typeof import("@/modules/cms/cms.public")>()), isPublishedCmsFile: async () => h.published }));
vi.mock("@/modules/files/files.service", () => ({
  readStoredFile: async (_c: unknown, id: string) => {
    const sharp = (await import("sharp")).default;
    const bytes = id.startsWith("pdf") ? Buffer.from("%PDF-1.4") : await sharp({ create: { width: 1200, height: 800, channels: 3, background: "#123456" } }).webp().toBuffer();
    return { bytes, mimeType: id.startsWith("pdf") ? "application/pdf" : "image/webp", originalName: "sample.webp", visibility: "PUBLIC", sha256: id.padEnd(64, "0"), publiclyReadable: true, purpose: "cms.image" };
  },
}));

import sharp from "sharp";
import robots from "@/app/robots";
import { GET } from "@/app/api/v1/files/[id]/route";
import { dateParts } from "@/components/public/date-block";
import { PhotoGrid, swipeStep } from "@/components/public/photo-grid";
import { NoticeRegister } from "@/components/public/post-layouts";
import { HighlightsSection } from "@/components/public/sections/highlights-section";
import { srcSet } from "@/components/public/site-image";
import { resetLocalLimiterForTests } from "@/lib/rate-limit";
import { rankMatches, searchTokens } from "@/modules/cms/cms.rules";

const html = (el: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(el);

describe("search", () => {
  it("splits English and Hindi into words, without repeats, bounded in length and number", () => {
    expect(searchTokens("  Sports-Day, sports ")).toEqual(["sports", "day"]);
    expect(searchTokens("वार्षिक परीक्षा")).toEqual(["वार्षिक", "परीक्षा"]);
    expect(searchTokens("%_'\";--")).toEqual([]);
    expect(searchTokens("a b c d e f g h")).toHaveLength(6);
    expect(searchTokens("x".repeat(500))[0]).toHaveLength(80);
  });

  it("needs every word; titles come before text", () => {
    const rows = [
      { title: "Notice", text: "about the sports day" },
      { title: "Sports day", text: "" },
      { title: "Sports kit", text: "" },
    ];
    expect(rankMatches(rows, ["sports", "day"]).map((r) => r.title)).toEqual(["Sports day", "Notice"]);
    expect(rankMatches(rows, [])).toEqual([]);
  });
});

describe("layouts", () => {
  it("dates are in the school's time zone, not the server's", () => {
    expect(dateParts(new Date("2026-12-31T20:00:00Z"), "Asia/Kolkata")).toEqual({ day: "1", month: "Jan", year: "2027", weekday: "Fri" });
  });

  it("notices: important ones first in their own block, the rest under their month, each once", () => {
    const n = (title: string, iso: string, pinned = false) => ({ href: `/notices/${title}`, title, summary: null, dateLabel: iso, dateTime: iso, parts: dateParts(new Date(iso), "UTC"), pinned });
    const out = html(createElement(NoticeRegister, { items: [n("urgent", "2026-10-02", true), n("dec", "2026-12-05"), n("nov", "2026-11-05")] }));
    expect(out.indexOf("Important")).toBeLessThan(out.indexOf("Dec 2026"));
    expect(out.indexOf("Dec 2026")).toBeLessThan(out.indexOf("Nov 2026"));
    expect(out).not.toContain("Oct 2026");
    for (const t of ["urgent", "dec", "nov"]) expect(out.split(`href="/notices/${t}"`)).toHaveLength(2);
  });

  it("an untitled block does not skip a heading level", () => {
    for (const layout of ["columns", "rows", "names"] as const) {
      expect(html(createElement(HighlightsSection, { items: [{ title: "T", text: "x" }], layout }))).toContain("<h2");
      expect(html(createElement(HighlightsSection, { heading: "H", items: [{ title: "T", text: "x" }], layout }))).toContain("<h3");
    }
  });

  it("photos are plain links without JavaScript; a swipe must be mostly sideways", () => {
    expect(html(createElement(PhotoGrid, { photos: [{ src: "/api/v1/files/p1", alt: "Sample", caption: null }] }))).toContain('<a href="/api/v1/files/p1"');
    expect([swipeStep(-80, 5), swipeStep(80, 5), swipeStep(-20, 0), swipeStep(-60, 200)]).toEqual([1, -1, 0, 0]);
  });
});

describe("small photo copies (?w=)", () => {
  beforeEach(() => {
    h.published = true;
    resetLocalLimiterForTests();
  });
  const get = (id: string, q = "") => GET(new Request(`http://localhost/api/v1/files/${id}${q}`), { params: Promise.resolve({ id }) });

  it("480 and 960 give a smaller WebP; any other width gives the original", async () => {
    const width = async (r: Response) => (await sharp(Buffer.from(await r.arrayBuffer())).metadata()).width;
    const small = await get("photo000001", "?w=480");
    expect(small.headers.get("content-type")).toBe("image/webp");
    expect(await width(small)).toBe(480);
    expect(await width(await get("photo000001", "?w=960"))).toBe(960);
    for (const q of ["", "?w=481", "?w=99999", "?w=-1", "?w=abc"]) expect(await width(await get("photo000001", q)), q).toBe(1200);
  });

  it("an unpublished photo is a 404 in every size; a PDF is never resized", async () => {
    expect((await get("pdf00000001", "?w=480")).headers.get("content-type")).toBe("application/pdf");
    h.published = false;
    for (const q of ["", "?w=480", "?w=960"]) expect((await get("draft000001", q)).status, q).toBe(404);
  });

  it("only our own files get a srcset", () => {
    expect(srcSet("/api/v1/files/a")).toContain("?w=480 480w");
    expect(srcSet("https://example.test/a.jpg")).toBeUndefined();
  });
});

describe("search engines", () => {
  it("staff, family and API addresses are kept out; published photos are readable", () => {
    const r = robots().rules as { allow: string[]; disallow: string[] };
    for (const p of ["/erp", "/admin", "/portal", "/api/", "/login"]) expect(r.disallow).toContain(p);
    expect(r.allow).toContain("/api/v1/files/");
  });
});
