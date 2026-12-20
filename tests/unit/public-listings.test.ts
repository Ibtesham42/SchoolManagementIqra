import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

/** Phase 8C-M2 — public listings and detail pages (notices, news, events, gallery, downloads). Offline; no database. */
const { cachedDetail, cachedPage, clearPublicCmsCacheForTests, PUBLIC_PAGE_SIZE, getPublishedAlbum, getPublishedPost } = await import("@/modules/cms/cms.public");
const { resetLocalLimiterForTests, RULES } = await import("@/lib/rate-limit");
const { parsePublicPage, Pager } = await import("@/components/public/pager");
const { groupDownloads, POST_AREA } = await import("@/app/(public)/site-data");
const { toPostListItem } = await import("@/app/(public)/post-views");
const { PostList } = await import("@/components/public/post-list");
const { PhotoGrid } = await import("@/components/public/photo-grid");
const { DownloadGroups } = await import("@/components/public/download-groups");

const ROOT = join(__dirname, "..", "..");
const PUBLIC = join(ROOT, "src", "app", "(public)");
const NOW = Date.UTC(2026, 11, 17, 6, 0, 0);
const html = (el: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(el);

const summary = (over: Record<string, unknown> = {}) => ({
  slug: "sports-day",
  title: "Sports day",
  summary: "Annual sports day",
  publishAt: new Date(NOW - 86_400_000),
  expiresAt: null,
  eventStartsAt: null,
  eventEndsAt: null,
  eventLocation: null,
  coverFileId: null,
  isPinned: false,
  ...over,
});

beforeEach(() => {
  clearPublicCmsCacheForTests();
  resetLocalLimiterForTests();
});

describe("?page= parsing", () => {
  it("accepts 1…500 only; anything else is page 1", () => {
    expect(parsePublicPage(undefined)).toBe(1);
    expect(parsePublicPage("2")).toBe(2);
    expect(parsePublicPage("500")).toBe(500);
    expect(parsePublicPage(["3", "9"])).toBe(3);
    for (const bad of ["0", "-1", "501", "999", "1000", "02", "1.5", "1e2", "abc", "", " 2", "2 "]) expect(parsePublicPage(bad), bad).toBe(1);
  });

  it("pager: no links on a single page; Newer / Older point at the neighbouring pages", () => {
    expect(html(createElement(Pager, { basePath: "/news", page: 1, hasMore: false }))).toBe("");
    const first = html(createElement(Pager, { basePath: "/news", page: 1, hasMore: true }));
    expect(first).toContain('href="/news?page=2"');
    expect(first).not.toContain("Newer");
    const second = html(createElement(Pager, { basePath: "/news", page: 2, hasMore: false }));
    expect(second).toContain('href="/news"');
    expect(second).not.toContain("Older");
  });
});

describe("listing pages: made-up ?page= values don't reach the database (security review M-1)", () => {
  beforeEach(() => {
    clearPublicCmsCacheForTests();
    resetLocalLimiterForTests();
  });

  it("cycling ?page=1..500 loads only the real pages, plus one count, per cache lifetime", async () => {
    const total = 30; // 3 real pages of 12
    const count = vi.fn(async () => total);
    const load = vi.fn(async () => [{ n: 1 }]);
    for (let round = 0; round < 3; round++) for (let page = 1; page <= 500; page++) await cachedPage("posts", "NOTICE", page, count, load, NOW + round * 1_000);
    expect(count).toHaveBeenCalledTimes(1);
    expect(load).toHaveBeenCalledTimes(Math.ceil(total / PUBLIC_PAGE_SIZE));
  });

  it("a page past the last one is empty without loading; page 1 always loads (even with nothing published)", async () => {
    const count = vi.fn(async () => 0);
    const load = vi.fn(async () => []);
    expect(await cachedPage("gallery", "albums", 7, count, load, NOW)).toEqual([]);
    expect(load).not.toHaveBeenCalled();
    expect(await cachedPage("gallery", "albums", 1, count, load, NOW)).toEqual([]);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("junk list keys can't push a cached detail out (separate caches)", async () => {
    const real = vi.fn(async () => ({ title: "Sports day" }));
    await cachedDetail("posts", "one:NEWS:sports-day", real, NOW);
    const count = vi.fn(async () => 100_000); // even if every page were "real"
    for (let page = 1; page <= 500; page++) await cachedPage("posts", "NEWS", page, count, async () => [], NOW);
    await cachedDetail("posts", "one:NEWS:sports-day", real, NOW + 1_000);
    expect(real).toHaveBeenCalledTimes(1);
  });
});

describe("detail lookups: cache, then the per-instance ceiling", () => {
  // The loader stands in for the database query (no Prisma mock): it counts how often the database would be reached.
  const counting = <T,>(value: T) => {
    const load = vi.fn(async () => value);
    return load;
  };

  it("a missing slug is loaded once, then served from the cache (misses are cached too)", async () => {
    const load = counting(null);
    expect(await cachedDetail("posts", "one:NOTICE:no-such", load, NOW)).toBeNull();
    expect(await cachedDetail("posts", "one:NOTICE:no-such", load, NOW + 1_000)).toBeNull();
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("malformed slugs are refused before any lookup (no database work)", async () => {
    for (const bad of ["Sports-Day", "a--b", "-a", "a/b", "%2e%2e", "x".repeat(121)]) expect(await getPublishedPost("NEWS", bad, NOW)).toBeNull();
    expect(await getPublishedAlbum("../etc", NOW)).toBeNull();
    // Nothing was spent from the ceiling either.
    const load = counting(null);
    for (let i = 0; i < RULES.cmsDetailInstanceLocal.limit; i++) await cachedDetail("posts", `k-${i}`, load, NOW);
    expect(load).toHaveBeenCalledTimes(RULES.cmsDetailInstanceLocal.limit);
  });

  it("a flood of made-up slugs stops at the ceiling: no load beyond it, refused lookups aren't cached", async () => {
    const load = counting(null);
    const limit = RULES.cmsDetailInstanceLocal.limit;
    for (let i = 0; i < limit + 50; i++) await cachedDetail(i % 2 ? "posts" : "gallery", `one:random-${i}`, load, NOW);
    expect(load).toHaveBeenCalledTimes(limit);
    // A real slug asked during the flood answers null (404) without loading …
    const real = counting({ title: "Sports day" });
    expect(await cachedDetail("posts", "one:NEWS:real-one", real, NOW)).toBeNull();
    expect(real).not.toHaveBeenCalled();
    // … and is loaded once the window has passed (nothing was cached for the refused lookup).
    expect(await cachedDetail("posts", "one:NEWS:real-one", real, NOW + 61_000)).toEqual({ title: "Sports day" });
    expect(real).toHaveBeenCalledTimes(1);
  });

  it("cache hits never spend the ceiling", async () => {
    const load = counting({ title: "x" });
    await cachedDetail("posts", "one:NEWS:hot", load, NOW);
    for (let i = 0; i < RULES.cmsDetailInstanceLocal.limit * 2; i++) expect(await cachedDetail("posts", "one:NEWS:hot", load, NOW)).toEqual({ title: "x" });
    expect(load).toHaveBeenCalledTimes(1);
    const other = counting({ title: "y" });
    expect(await cachedDetail("posts", "one:NEWS:other", other, NOW)).toEqual({ title: "y" });
  });

  it("post and album detail reads go through the ceiling (source check)", () => {
    const src = readFileSync(join(ROOT, "src", "modules", "cms", "cms.public.ts"), "utf8");
    expect(src).toMatch(/cachedDetail\("posts", `one:\$\{kind\}:\$\{slug\}`/);
    expect(src).toMatch(/cachedDetail\("gallery", `one:\$\{slug\}`/);
    expect(src).toMatch(/hitLocal\(RULES\.cmsDetailInstanceLocal/);
  });
});

describe("list cards and groups", () => {
  it("events are dated by their start (with time) and show the place; notices by publish date, no place", () => {
    const ev = toPostListItem("EVENT", summary({ eventStartsAt: new Date(Date.UTC(2026, 11, 20, 4, 30)), eventLocation: "Main ground", coverFileId: "f1" }), "Asia/Kolkata");
    expect(ev.href).toBe(`${POST_AREA.EVENT}/sports-day`);
    expect(ev.dateTime).toBe("2026-12-20T04:30:00.000Z");
    expect(ev.dateLabel).toMatch(/10:00/);
    expect(ev.location).toBe("Main ground");
    expect(ev.imageSrc).toBe("/api/v1/files/f1");
    const n = toPostListItem("NOTICE", summary({ eventLocation: "ignored" }), "Asia/Kolkata");
    expect(n.location).toBeNull();
    expect(n.href).toBe("/notices/sports-day");
  });

  it("slugs are URL-encoded in links", () => {
    expect(toPostListItem("NEWS", summary({ slug: "a b" }), "UTC").href).toBe("/news/a%20b");
  });

  it("downloads: named categories in first-seen order, uncategorised last as Other; no categories → one unnamed group", () => {
    const rows = [{ category: "Forms", t: 1 }, { category: null, t: 2 }, { category: "Fees", t: 3 }, { category: "Forms", t: 4 }, { category: "  ", t: 5 }];
    expect(groupDownloads(rows).map((g) => [g.category, g.rows.map((r) => r.t)])).toEqual([
      ["Forms", [1, 4]],
      ["Fees", [3]],
      ["Other", [2, 5]],
    ]);
    expect(groupDownloads([{ category: null }]).map((g) => g.category)).toEqual([""]);
    expect(groupDownloads([])).toEqual([]);
  });

  it("render: empty states, decorative covers, photo descriptions as alt text, 44 px download targets", () => {
    expect(html(createElement(PostList, { items: [], emptyText: "No news yet." }))).toContain("No news yet.");
    const list = html(createElement(PostList, { items: [toPostListItem("NEWS", summary({ coverFileId: "f1", isPinned: true }), "UTC")], emptyText: "" }));
    expect(list).toContain('alt=""');
    expect(list).toContain("Pinned");
    const photos = html(createElement(PhotoGrid, { photos: [{ src: "/api/v1/files/p1", alt: "Students at the science fair", caption: "Science fair 2026" }] }));
    expect(photos).toContain('alt="Students at the science fair"');
    expect(photos).toContain("<figcaption");
    const dl = html(createElement(DownloadGroups, { groups: [{ category: "Forms", rows: [{ href: "/api/v1/files/d1", title: "Admission form", description: null }] }] }));
    expect(dl).toContain("min-h-11");
    expect(dl).toContain("<h2");
    expect(html(createElement(DownloadGroups, { groups: [] }))).toContain("No downloads yet.");
  });
});

describe("routes (source checks)", () => {
  const files = (dir: string): string[] => readdirSync(dir).flatMap((f) => (statSync(join(dir, f)).isDirectory() ? files(join(dir, f)) : [join(dir, f)]));
  const read = (...p: string[]) => readFileSync(join(PUBLIC, ...p), "utf8");

  it("every M2 route exists and section links point at them", () => {
    for (const r of ["notices", "news", "events"]) {
      expect(read(r, "page.tsx")).toContain("PostListingPage");
      expect(read(r, "[slug]", "page.tsx")).toContain("PostDetailPage");
    }
    expect(read("gallery", "page.tsx")).toContain("listPublishedAlbums");
    expect(read("gallery", "[slug]", "page.tsx")).toContain("notFound()");
    expect(read("downloads", "page.tsx")).toContain("listPublishedDownloads");
    expect(POST_AREA).toEqual({ NOTICE: "/notices", NEWS: "/news", EVENT: "/events" });
  });

  it("public pages read CMS data only through cms.public (published only), never the CMS services or Prisma", () => {
    for (const f of files(PUBLIC).filter((f) => /\.tsx?$/.test(f))) {
      const src = readFileSync(f, "utf8");
      expect(src, f).not.toMatch(/@\/modules\/cms\/cms(-posts|-gallery)?\.service/);
      expect(src, f).not.toMatch(/@\/lib\/db|@\/generated\/prisma/);
      expect(src, f).not.toMatch(/force-static|revalidate\s*=/);
    }
  });

  it("detail pages 404 on anything unpublished", () => {
    expect(read("post-views.tsx")).toMatch(/if \(!post\) notFound\(\)/);
    expect(read("gallery", "[slug]", "page.tsx")).toMatch(/if \(!album\) notFound\(\)/);
  });
});
