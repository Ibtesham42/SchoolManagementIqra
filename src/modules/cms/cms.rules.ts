/**
 * Phase 8B-M1 — pure CMS rules (PHASE_8_PLAN §2.3–§2.7). No database, no React: unit-tested.
 */

/** System pages: created idempotently by the service, never deleted (P8-O6). */
export const SYSTEM_PAGES = [
  { slug: "home", title: "Home" },
  { slug: "about", title: "About us" },
  { slug: "academics", title: "Academics" },
  { slug: "admissions", title: "Admissions" },
  { slug: "contact", title: "Contact us" },
  { slug: "principal-message", title: "Principal's message" },
  { slug: "history-vision", title: "History and vision" },
  { slug: "facilities", title: "Facilities" },
  { slug: "staff", title: "Our staff" },
] as const;
export type SystemPageSlug = (typeof SYSTEM_PAGES)[number]["slug"];

/** Same format as the database CHECKs on cms_page / cms_post / cms_gallery_album slugs. */
export const SLUG_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/** Pure: a URL slug from a title — lower case ASCII letters and digits joined by single dashes, at most `max`. */
export function slugify(title: string, max = 80): string {
  const s = title
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, max)
    .replace(/-+$/g, "");
  return s || "page";
}

/**
 * Pure: may a dated CMS row be shown publicly at `now`? PUBLISHED, start reached, not expired, not deleted. Every
 * public read applies this in SQL too (cms.public); this function is the single statement of the rule for tests and
 * for the in-memory filter of cached lists (a cached list can outlive a row's expiry).
 */
export function isPubliclyVisible(
  row: { status: string; publishAt: Date | null; expiresAt?: Date | null; deletedAt?: Date | null },
  now: Date,
): boolean {
  if (row.status !== "PUBLISHED" || row.deletedAt) return false;
  if (!row.publishAt || row.publishAt > now) return false;
  return !row.expiresAt || row.expiresAt > now;
}

/**
 * Pure (P8-O3): a Google Maps embed URL as copied from "Share → Embed a map": https://www.google.com/maps/embed?pb=…
 * Only this origin is allowed in CSP frame-src; anything else is refused when the setting is saved.
 */
export function isGoogleMapsEmbedUrl(value: string): boolean {
  if (value.length > 2000) return false;
  try {
    const u = new URL(value);
    return u.protocol === "https:" && u.hostname === "www.google.com" && u.port === "" && !u.username && !u.password && (u.pathname === "/maps/embed" || u.pathname.startsWith("/maps/embed/"));
  } catch {
    return false;
  }
}

/** Pure: next sort order for an appended item. */
export function nextSortOrder(existing: readonly { sortOrder: number }[]): number {
  return existing.reduce((m, r) => Math.max(m, r.sortOrder + 1), 0);
}

/**
 * Pure: the new order of ids after moving one up or down (mobile reorder buttons). Unknown id or a move past either
 * end returns the list unchanged.
 */
export function moveItem(ids: readonly string[], id: string, direction: "up" | "down"): string[] {
  const i = ids.indexOf(id);
  const j = direction === "up" ? i - 1 : i + 1;
  if (i < 0 || j < 0 || j >= ids.length) return [...ids];
  const out = [...ids];
  [out[i], out[j]] = [out[j]!, out[i]!];
  return out;
}

/** Pure: is `ids` exactly a permutation of `current` (a reorder may not add, drop or duplicate items)? */
export function isPermutation(ids: readonly string[], current: readonly string[]): boolean {
  if (ids.length !== current.length || new Set(ids).size !== ids.length) return false;
  const set = new Set(current);
  return ids.every((id) => set.has(id));
}

// ───────────────────────────── 8B-M2 ─────────────────────────────

/**
 * Pure: the publish window at the moment of publishing. No start → now; an expiry must be after the start and in the
 * future (publishing something already expired would publish nothing).
 */
export function publishWindow(publishAt: Date | null, expiresAt: Date | null, now: Date): { publishAt: Date; expiresAt: Date | null } | { error: string } {
  const start = publishAt ?? now;
  if (expiresAt && expiresAt <= start) return { error: "The end of the display period must be after its start." };
  if (expiresAt && expiresAt <= now) return { error: "The display period has already ended. Change the end date first." };
  return { publishAt: start, expiresAt };
}

/** Pure: event fields are consistent with the kind (mirrors the cms_post_event CHECK, with readable messages). */
export function eventFieldsError(kind: string, f: { eventStartsAt: Date | null; eventEndsAt: Date | null; eventLocation: string | null }): string | null {
  if (kind !== "EVENT") return f.eventStartsAt || f.eventEndsAt || f.eventLocation ? "Only events have a date, time and place." : null;
  if (!f.eventStartsAt) return "Enter when the event starts.";
  if (f.eventEndsAt && f.eventEndsAt < f.eventStartsAt) return "The event can't end before it starts.";
  return null;
}

/**
 * Pure: who may change a dated CMS record. Drafts: cms.edit. Anything already published or archived changes what the
 * public sees (or saw), so editing it needs cms.publish as well — the publish workflow can't be bypassed by an edit.
 */
export function requiredToEdit(status: string): ("cms.edit" | "cms.publish")[] {
  return status === "DRAFT" ? ["cms.edit"] : ["cms.edit", "cms.publish"];
}

export const MENU_MAX_ITEMS_PER_LOCATION = 40;

/** Pure: a menu parent must be a top-level item of the same location (two levels at most). */
export function menuParentError(parent: { location: string; parentId: string | null } | null, location: string, parentIdGiven: boolean): string | null {
  if (!parentIdGiven) return null;
  if (!parent) return "The parent menu item no longer exists.";
  if (parent.location !== location) return "A sub-item must be in the same menu as its parent.";
  if (parent.parentId) return "Menus have two levels at most.";
  return null;
}

// ───────────────────────────── Public search ─────────────────────────────

const fold = (s: string) => s.normalize("NFKC").toLowerCase();

/** Pure: the words of a search, at most 6 (from the first 80 characters). Works for Hindi as well as English. */
export function searchTokens(query: string): string[] {
  return [...new Set(fold(query.slice(0, 80)).split(/[^\p{L}\p{M}\p{N}]+/u).filter(Boolean))].slice(0, 6);
}

/** Pure: the entries that contain every word, those with all the words in the title first; otherwise the order is kept. */
export function rankMatches<T extends { title: string; text: string }>(entries: readonly T[], tokens: readonly string[]): T[] {
  if (tokens.length === 0) return [];
  const inTitle: T[] = [];
  const inText: T[] = [];
  for (const e of entries) {
    const title = fold(e.title);
    if (tokens.every((t) => title.includes(t))) inTitle.push(e);
    else {
      const all = `${title} ${fold(e.text)}`;
      if (tokens.every((t) => all.includes(t))) inText.push(e);
    }
  }
  return [...inTitle, ...inText];
}
