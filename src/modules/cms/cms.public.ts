import { prisma } from "@/lib/db";
import { hitLocal, RULES } from "@/lib/rate-limit";
import { anonymousFileMisses } from "@/lib/http/public-file-guards";
import { TtlCache } from "@/lib/ttl-cache";
import { richTextToPlain } from "@/lib/rich-text";
import { isPubliclyVisible, rankMatches, searchTokens, SYSTEM_PAGES } from "./cms.rules";
import { isSectionType, SECTION_SCHEMAS, type SectionType } from "./sections";

/**
 * Phase 8B-M1 — the ONLY public reads of CMS content (PHASE_8_PLAN §2.5). Unauthenticated by design: returns published
 * snapshots only, never drafts, actors or ids of people.
 *
 * Cached in-process (60 s, ≤ 200 pages; missing pages cached too) so crawlers and visitors don't reach Neon on every
 * request. A publish on this instance invalidates its entry at once; other instances catch up within the TTL.
 * Pages render dynamically (nonce CSP, ADR-024) — only this data is cached. Snapshot sections are re-validated on
 * read: a section that no longer matches its schema is dropped from the page rather than rendered.
 */
export type PublicPage = { slug: string; title: string; description: string | null; publishedAt: Date; sections: { type: SectionType; content: unknown }[] };

export const PUBLIC_PAGE_TTL_MS = 60 * 1000;
const pages = new TtlCache<PublicPage | null>(PUBLIC_PAGE_TTL_MS, 200);

export async function getPublishedPage(slug: string, now = Date.now()): Promise<PublicPage | null> {
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug) || slug.length > 80) return null; // malformed → no database work
  const hit = pages.get(slug, now);
  if (hit !== undefined) return hit;
  const row = await prisma.cmsPage.findFirst({ where: { slug, deletedAt: null, publishedAt: { not: null } }, select: { slug: true, published: true, publishedAt: true } });
  const page = row && row.publishedAt ? toPublicPage(row.slug, row.published, row.publishedAt) : null;
  pages.set(slug, page, now);
  return page;
}

/** Pure: a stored snapshot → the public page, dropping anything that doesn't validate. */
export function toPublicPage(slug: string, snapshot: unknown, publishedAt: Date): PublicPage | null {
  if (!snapshot || typeof snapshot !== "object" || Array.isArray(snapshot)) return null;
  const s = snapshot as Record<string, unknown>;
  if (typeof s.title !== "string") return null;
  const sections = Array.isArray(s.sections) ? s.sections : [];
  const valid: PublicPage["sections"] = [];
  for (const sec of sections) {
    if (!sec || typeof sec !== "object") continue;
    const { type, content } = sec as { type?: unknown; content?: unknown };
    if (typeof type !== "string" || !isSectionType(type)) continue;
    const parsed = SECTION_SCHEMAS[type].safeParse(content);
    if (parsed.success) valid.push({ type, content: parsed.data });
  }
  return { slug, title: s.title, description: typeof s.description === "string" ? s.description : null, publishedAt, sections: valid };
}

/** Called by the CMS service after a publish / unpublish commits. */
export function invalidatePublishedPage(slug: string): void {
  pages.delete(slug);
  fileGate.clear(); // page images may have been added or removed
  anonymousFileMisses.clear();
}

// ───────────────────────────── 8B-M2: posts, downloads, gallery, menus ─────────────────────────────
// Lists are cached per instance (60 s) and re-filtered in memory with isPubliclyVisible on every read, so a row that
// expires or reaches its start inside the cache lifetime is still shown or hidden on time. Any CMS write on this
// instance clears the affected area at once (invalidateCmsArea).

export type CmsArea = "posts" | "downloads" | "gallery" | "menu";
const LIST_TTL_MS = 60 * 1000;
const areas: Record<CmsArea, TtlCache<unknown>> = {
  posts: new TtlCache(LIST_TTL_MS, 200),
  downloads: new TtlCache(LIST_TTL_MS, 50),
  gallery: new TtlCache(LIST_TTL_MS, 200),
  menu: new TtlCache(LIST_TTL_MS, 4),
};
/**
 * Detail lookups have their own caches (8C security review M-1): list keys (made-up ?page= values) can't push a real
 * post or album out, so genuine detail views don't spend the per-instance ceiling.
 */
const details: Record<"posts" | "gallery", TtlCache<unknown>> = {
  posts: new TtlCache(LIST_TTL_MS, 300),
  gallery: new TtlCache(LIST_TTL_MS, 300),
};
const fileGate = new TtlCache<boolean>(LIST_TTL_MS, 2000);

async function cached<T>(area: CmsArea, key: string, load: () => Promise<T>, now: number): Promise<T> {
  const c = areas[area].get(key, now);
  if (c !== undefined) return c as T;
  const v = await load();
  areas[area].set(key, v, now);
  return v;
}

/**
 * Detail lookups (one post / one album by slug) from a public URL: a cache hit is free; a miss spends one unit of the
 * per-instance ceiling (8C-M2, `cmsDetailInstanceLocal`) before touching the database. Over the ceiling → null (the
 * page answers 404), so a flood of made-up slugs can't reach Neon. Nothing is cached for a refused lookup.
 */
export async function cachedDetail<T>(area: "posts" | "gallery", key: string, load: () => Promise<T | null>, now: number): Promise<T | null> {
  const c = details[area].get(key, now);
  if (c !== undefined) return c as T | null;
  if (!hitLocal(RULES.cmsDetailInstanceLocal, "instance", now).allowed) return null;
  const v = await load();
  details[area].set(key, v, now);
  return v;
}

/**
 * One page of a public listing (8C security review M-1). The published total is cached (one key per list), so a page
 * past the last one is answered as empty WITHOUT a query: cycling ?page=1..500 reaches the database at most once per
 * real page and once for the count per cache lifetime, instead of once per made-up page.
 */
export async function cachedPage<R>(area: "posts" | "gallery", list: string, page: number, countRows: () => Promise<number>, loadPage: () => Promise<R[]>, now: number): Promise<R[]> {
  if (page > 1) {
    const total = await cached(area, `count:${list}`, countRows, now);
    if ((page - 1) * PUBLIC_PAGE_SIZE >= total) return [];
  }
  return cached(area, `list:${list}:${page}`, loadPage, now);
}

/** Called by the CMS services after a write commits. */
export function invalidateCmsArea(area: CmsArea): void {
  areas[area].clear();
  if (area === "posts" || area === "gallery") details[area].clear();
  fileGate.clear();
  anonymousFileMisses.clear(); // a just-published file must not stay hidden behind a remembered 404
}

const PUBLISHED_WINDOW = (now: Date) => ({ status: "PUBLISHED" as const, deletedAt: null, publishAt: { lte: now }, OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] });
const postSelect = { slug: true, title: true, summary: true, publishAt: true, expiresAt: true, eventStartsAt: true, eventEndsAt: true, eventLocation: true, coverFileId: true, isPinned: true } as const;
export type PublicPostSummary = { slug: string; title: string; summary: string | null; publishAt: Date; expiresAt: Date | null; eventStartsAt: Date | null; eventEndsAt: Date | null; eventLocation: string | null; coverFileId: string | null; isPinned: boolean };
type Kind = "NOTICE" | "NEWS" | "EVENT";
export const PUBLIC_PAGE_SIZE = 12;

const visible = (r: { publishAt: Date | null; expiresAt?: Date | null }, now: Date) => isPubliclyVisible({ status: "PUBLISHED", publishAt: r.publishAt, expiresAt: r.expiresAt ?? null }, now);

/** Published posts of a kind, pinned first, newest first; page ≥ 1, fixed page size (bounded). */
export async function listPublishedPosts(kind: Kind, page = 1, nowMs = Date.now()): Promise<{ rows: PublicPostSummary[]; hasMore: boolean }> {
  const p = Number.isInteger(page) && page >= 1 && page <= 500 ? page : 1;
  const now = new Date(nowMs);
  const rows = await cachedPage(
    "posts",
    kind,
    p,
    () => prisma.cmsPost.count({ where: { kind, ...PUBLISHED_WINDOW(now) } }),
    async () =>
      (await prisma.cmsPost.findMany({ where: { kind, ...PUBLISHED_WINDOW(now) }, orderBy: [{ isPinned: "desc" }, { publishAt: "desc" }, { id: "asc" }], skip: (p - 1) * PUBLIC_PAGE_SIZE, take: PUBLIC_PAGE_SIZE + 1, select: postSelect })) as PublicPostSummary[],
    nowMs,
  );
  const live = rows.filter((r) => visible(r, now));
  return { rows: live.slice(0, PUBLIC_PAGE_SIZE), hasMore: rows.length > PUBLIC_PAGE_SIZE };
}

/** Published events that haven't finished yet, soonest first (at most 20). */
export async function listUpcomingEvents(nowMs = Date.now()): Promise<PublicPostSummary[]> {
  const now = new Date(nowMs);
  const rows = await cached("posts", "upcoming", async () =>
    (await prisma.cmsPost.findMany({
      where: { kind: "EVENT", ...PUBLISHED_WINDOW(now), AND: [{ OR: [{ eventEndsAt: { gte: now } }, { eventEndsAt: null, eventStartsAt: { gte: new Date(nowMs - 24 * 3600 * 1000) } }] }] },
      orderBy: [{ eventStartsAt: "asc" }, { id: "asc" }],
      take: 20,
      select: postSelect,
    })) as PublicPostSummary[], nowMs);
  return rows.filter((r) => visible(r, now));
}

/** Published events that are over (the exact opposite of listUpcomingEvents), latest first, 12 per page. */
export async function listPastEvents(page = 1, nowMs = Date.now()): Promise<{ rows: PublicPostSummary[]; hasMore: boolean }> {
  const p = Number.isInteger(page) && page >= 1 && page <= 500 ? page : 1;
  const now = new Date(nowMs);
  const where = { kind: "EVENT" as const, ...PUBLISHED_WINDOW(now), AND: [{ OR: [{ eventEndsAt: { lt: now } }, { eventEndsAt: null, eventStartsAt: { lt: new Date(nowMs - 24 * 3600 * 1000) } }] }] };
  const rows = await cachedPage(
    "posts",
    "past-events",
    p,
    () => prisma.cmsPost.count({ where }),
    async () => (await prisma.cmsPost.findMany({ where, orderBy: [{ eventStartsAt: "desc" }, { id: "asc" }], skip: (p - 1) * PUBLIC_PAGE_SIZE, take: PUBLIC_PAGE_SIZE + 1, select: postSelect })) as PublicPostSummary[],
    nowMs,
  );
  return { rows: rows.filter((r) => visible(r, now)).slice(0, PUBLIC_PAGE_SIZE), hasMore: rows.length > PUBLIC_PAGE_SIZE };
}

export type PublicPost = PublicPostSummary & { body: string; kind: Kind };
export async function getPublishedPost(kind: Kind, slug: string, nowMs = Date.now()): Promise<PublicPost | null> {
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug) || slug.length > 120) return null;
  const now = new Date(nowMs);
  const row = await cachedDetail("posts", `one:${kind}:${slug}`, async () =>
    (await prisma.cmsPost.findFirst({ where: { kind, slug, ...PUBLISHED_WINDOW(now) }, select: { ...postSelect, body: true, kind: true } })) as PublicPost | null, nowMs);
  return row && visible(row, now) ? row : null;
}

export type PublicDownload = { id: string; title: string; description: string | null; category: string | null; fileId: string; publishAt: Date; expiresAt: Date | null };
export async function listPublishedDownloads(nowMs = Date.now()): Promise<PublicDownload[]> {
  const now = new Date(nowMs);
  const rows = await cached("downloads", "all", async () =>
    (await prisma.cmsDownload.findMany({ where: PUBLISHED_WINDOW(now), orderBy: [{ sortOrder: "asc" }, { title: "asc" }], take: 200, select: { id: true, title: true, description: true, category: true, fileId: true, publishAt: true, expiresAt: true } })) as PublicDownload[], nowMs);
  return rows.filter((r) => visible(r, now));
}

const ALBUM_WINDOW = (now: Date) => ({ status: "PUBLISHED" as const, deletedAt: null, publishAt: { lte: now } });
export type PublicAlbumSummary = { slug: string; title: string; description: string | null; occasionOn: Date | null; publishAt: Date; coverFileId: string | null; coverAlt: string | null; imageCount: number };
export async function listPublishedAlbums(page = 1, nowMs = Date.now()): Promise<{ rows: PublicAlbumSummary[]; hasMore: boolean }> {
  const p = Number.isInteger(page) && page >= 1 && page <= 500 ? page : 1;
  const now = new Date(nowMs);
  const rows = await cachedPage("gallery", "albums", p, () => prisma.cmsGalleryAlbum.count({ where: { ...ALBUM_WINDOW(now), images: { some: {} } } }), async () => {
    const albums = await prisma.cmsGalleryAlbum.findMany({
      where: { ...ALBUM_WINDOW(now), images: { some: {} } },
      orderBy: [{ occasionOn: { sort: "desc", nulls: "last" } }, { publishAt: "desc" }, { id: "asc" }],
      skip: (p - 1) * PUBLIC_PAGE_SIZE,
      take: PUBLIC_PAGE_SIZE + 1,
      select: { slug: true, title: true, description: true, occasionOn: true, publishAt: true, _count: { select: { images: true } }, images: { orderBy: [{ sortOrder: "asc" }, { id: "asc" }], take: 1, select: { fileId: true, altText: true } } },
    });
    return albums.map((a) => ({ slug: a.slug, title: a.title, description: a.description, occasionOn: a.occasionOn, publishAt: a.publishAt!, coverFileId: a.images[0]?.fileId ?? null, coverAlt: a.images[0]?.altText ?? null, imageCount: a._count.images }));
  }, nowMs);
  const live = rows.filter((r) => r.publishAt <= now);
  return { rows: live.slice(0, PUBLIC_PAGE_SIZE), hasMore: rows.length > PUBLIC_PAGE_SIZE };
}

export type PublicAlbum = { slug: string; title: string; description: string | null; occasionOn: Date | null; publishAt: Date; images: { fileId: string; altText: string; caption: string | null }[] };
export async function getPublishedAlbum(slug: string, nowMs = Date.now()): Promise<PublicAlbum | null> {
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug) || slug.length > 120) return null;
  const now = new Date(nowMs);
  const a = await cachedDetail("gallery", `one:${slug}`, async () =>
    (await prisma.cmsGalleryAlbum.findFirst({
      where: { slug, ...ALBUM_WINDOW(now) },
      select: { slug: true, title: true, description: true, occasionOn: true, publishAt: true, images: { orderBy: [{ sortOrder: "asc" }, { id: "asc" }], take: 500, select: { fileId: true, altText: true, caption: true } } },
    })) as PublicAlbum | null, nowMs);
  return a && a.publishAt <= now ? a : null;
}

// ───────────────────────────── Search and sitemap ─────────────────────────────

export type PublicIndexEntry = { area: "Notices" | "News" | "Events" | "Gallery" | "Downloads" | "Pages"; title: string; text: string; href: string; publishAt: Date };
const POST_INDEX = { NOTICE: ["Notices", "/notices"], NEWS: ["News", "/news"], EVENT: ["Events", "/events"] } as const;
const INDEX_MAX = 300;

/**
 * Everything published that has a title: the newest 300 posts and 200 albums, and the downloads. Titles and summaries only.
 * Loaded once per cache lifetime whatever is searched for, so a flood of made-up searches never reaches the database.
 */
export async function listPublishedIndex(nowMs = Date.now()): Promise<PublicIndexEntry[]> {
  const now = new Date(nowMs);
  const [posts, albums, downloads] = await Promise.all([
    cached("posts", "index", () => prisma.cmsPost.findMany({ where: PUBLISHED_WINDOW(now), orderBy: [{ publishAt: "desc" }, { id: "asc" }], take: INDEX_MAX, select: { kind: true, slug: true, title: true, summary: true, publishAt: true, expiresAt: true, eventLocation: true } }), nowMs),
    cached("gallery", "index", () => prisma.cmsGalleryAlbum.findMany({ where: { ...ALBUM_WINDOW(now), images: { some: {} } }, orderBy: [{ publishAt: "desc" }, { id: "asc" }], take: 200, select: { slug: true, title: true, description: true, publishAt: true } }), nowMs),
    listPublishedDownloads(nowMs),
  ]);
  return [
    ...posts.filter((r) => visible(r, now)).map((r) => ({ area: POST_INDEX[r.kind][0], title: r.title, text: [r.summary, r.eventLocation].filter(Boolean).join(" · "), href: `${POST_INDEX[r.kind][1]}/${encodeURIComponent(r.slug)}`, publishAt: r.publishAt! })),
    ...albums.filter((a) => a.publishAt && a.publishAt <= now).map((a) => ({ area: "Gallery" as const, title: a.title, text: a.description ?? "", href: `/gallery/${encodeURIComponent(a.slug)}`, publishAt: a.publishAt! })),
    ...downloads.map((d) => ({ area: "Downloads" as const, title: d.title, text: [d.description, d.category].filter(Boolean).join(" · "), href: `/api/v1/files/${encodeURIComponent(d.fileId)}`, publishAt: d.publishAt })),
  ];
}

/** Public search: published pages (with their text), posts, albums and downloads that contain every word. At most 40. */
export async function searchPublished(query: string, nowMs = Date.now()): Promise<PublicIndexEntry[]> {
  const tokens = searchTokens(query);
  if (tokens.length === 0) return [];
  const [index, pages] = await Promise.all([listPublishedIndex(nowMs), Promise.all(SYSTEM_PAGES.filter((p) => p.slug !== "home").map((p) => getPublishedPage(p.slug, nowMs)))]);
  const written = pages.flatMap((p): PublicIndexEntry[] => {
    if (!p) return [];
    const body = p.sections.flatMap((s) => {
      const c = s.content as { heading?: string; body?: string; items?: { title: string; text: string }[] };
      return [c.heading ?? "", c.body ? richTextToPlain(c.body) : "", ...(c.items ?? []).map((i) => `${i.title} ${i.text}`)];
    });
    return [{ area: "Pages", title: p.title, text: [p.description ?? "", ...body].filter(Boolean).join(" "), href: `/${p.slug}`, publishAt: p.publishedAt }];
  });
  return rankMatches([...written, ...index], tokens).slice(0, 40);
}

export type PublicMenuItem = { label: string; href: string; openInNewTab: boolean; children: { label: string; href: string; openInNewTab: boolean }[] };
/** Visible items of a menu as a two-level tree (a hidden parent hides its children). */
export async function getMenu(location: "HEADER" | "FOOTER", nowMs = Date.now()): Promise<PublicMenuItem[]> {
  return cached("menu", location, async () => {
    const rows = await prisma.cmsMenuItem.findMany({ where: { location, isVisible: true }, orderBy: [{ sortOrder: "asc" }, { id: "asc" }], take: 200, select: { id: true, parentId: true, label: true, href: true, openInNewTab: true } });
    return buildMenuTree(rows);
  }, nowMs);
}

/** Pure: flat rows → two-level tree; orphans (parent hidden or missing) and deeper items are dropped. */
export function buildMenuTree(rows: readonly { id: string; parentId: string | null; label: string; href: string; openInNewTab: boolean }[]): PublicMenuItem[] {
  const top = rows.filter((r) => !r.parentId);
  const ids = new Set(top.map((t) => t.id));
  return top.map((t) => ({
    label: t.label,
    href: t.href,
    openInNewTab: t.openInNewTab,
    children: rows.filter((r) => r.parentId === t.id && ids.has(r.parentId)).map((c) => ({ label: c.label, href: c.href, openInNewTab: c.openInNewTab })),
  }));
}

/**
 * The publication gate for PUBLIC cms.* files (PHASE_8_PLAN §2.3): may an anonymous visitor read this file now? Only if
 * it is the cover of a visible post, the file of a visible download, a photo of a published album, or an image on a
 * published page. A draft's files are never served publicly, even with a known id. Cached (60 s, ≤ 2,000 ids).
 */
export async function isPublishedCmsFile(fileId: string, nowMs = Date.now()): Promise<boolean> {
  const c = fileGate.get(fileId, nowMs);
  if (c !== undefined) return c;
  const now = new Date(nowMs);
  const [row] = await prisma.$queryRaw<{ ok: boolean }[]>`
    SELECT (
      EXISTS (SELECT 1 FROM cms_post WHERE cover_file_id = ${fileId} AND status = 'PUBLISHED' AND deleted_at IS NULL AND publish_at <= ${now} AND (expires_at IS NULL OR expires_at > ${now}))
      OR EXISTS (SELECT 1 FROM cms_download WHERE file_id = ${fileId} AND status = 'PUBLISHED' AND deleted_at IS NULL AND publish_at <= ${now} AND (expires_at IS NULL OR expires_at > ${now}))
      OR EXISTS (SELECT 1 FROM cms_gallery_image i JOIN cms_gallery_album a ON a.id = i.album_id WHERE i.file_id = ${fileId} AND a.status = 'PUBLISHED' AND a.deleted_at IS NULL AND a.publish_at <= ${now})
      OR EXISTS (SELECT 1 FROM cms_page WHERE deleted_at IS NULL AND published IS NOT NULL
                 AND jsonb_path_exists(published, '$.sections[*].content.imageFileId ? (@ == $id)', jsonb_build_object('id', ${fileId}::text)))
    ) AS ok`;
  const ok = row?.ok === true;
  fileGate.set(fileId, ok, nowMs);
  return ok;
}

/** Test helper. */
export function clearPublicCmsCacheForTests(): void {
  pages.clear();
  for (const a of Object.values(areas)) a.clear();
  for (const d of Object.values(details)) d.clear();
  fileGate.clear();
}
