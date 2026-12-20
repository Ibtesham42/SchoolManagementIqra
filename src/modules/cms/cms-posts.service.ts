import { randomUUID } from "node:crypto";
import { audit } from "@/lib/audit";
import { prisma, type Tx } from "@/lib/db";
import { isUniqueViolationOf } from "@/lib/db-errors";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/errors";
import { processCmsImage } from "@/lib/images/photo";
import { enforce, RULES } from "@/lib/rate-limit";
import type { AuthContext } from "@/lib/rbac/authorize";
import { discardUpload, livePublicFileIds, prepareUpload, recordUpload, retireStoredFile, type PreparedUpload } from "@/modules/files/files.service";
import { getSchoolTimezone } from "@/modules/settings/settings.public";
import { actorOf, assertVersion, need, orNull, schoolInstant, write } from "./cms.common";
import { invalidateCmsArea } from "./cms.public";
import { eventFieldsError, publishWindow, requiredToEdit, slugify } from "./cms.rules";
import type { CreatePostInput, DownloadFieldsInput, RecordRefInput, UpdateDownloadInput, UpdatePostInput } from "./cms.schemas";

/**
 * Phase 8B-M2 — public notices, news and events, and downloads (PHASE_8_PLAN §2.3).
 *
 * Drafts: `cms.edit`. Publishing, archiving and any change to something already published or archived: `cms.publish`
 * too (requiredToEdit) — an edit can't bypass the publish workflow. Every write locks the row (FOR UPDATE), checks
 * the version, increments it and is audited (titles only, never bodies). Slugs are fixed at creation so public links
 * stay stable. Files are PUBLIC (cms.image / cms.download) but served to visitors only while published (file gate).
 */
const POST_SLUG_KEY = { index: "cms_post_live_slug_key", fields: ["kind", "slug"] };
const POST_NOT_FOUND = "Post not found.";
const DOWNLOAD_NOT_FOUND = "Download not found.";
export const CMS_LIST_PAGE_SIZE = 25;

type Kind = "NOTICE" | "NEWS" | "EVENT";

// ───────────────────────────── posts: reads ─────────────────────────────

export async function listPostsForEdit(ctx: AuthContext, input: { kind: Kind; status?: "DRAFT" | "PUBLISHED" | "ARCHIVED"; page?: number }) {
  need(ctx, "cms.read");
  const page = Math.max(1, Math.min(input.page ?? 1, 1000));
  const where = { kind: input.kind, deletedAt: null, ...(input.status ? { status: input.status } : {}) };
  const [rows, total] = await Promise.all([
    prisma.cmsPost.findMany({
      where,
      orderBy: [{ updatedAt: "desc" }, { id: "asc" }],
      skip: (page - 1) * CMS_LIST_PAGE_SIZE,
      take: CMS_LIST_PAGE_SIZE,
      select: { id: true, slug: true, title: true, status: true, publishAt: true, expiresAt: true, eventStartsAt: true, isPinned: true, coverFileId: true, updatedAt: true, version: true },
    }),
    prisma.cmsPost.count({ where }),
  ]);
  return { rows, total, page, pageSize: CMS_LIST_PAGE_SIZE };
}

export async function getPostForEdit(ctx: AuthContext, id: string) {
  need(ctx, "cms.read");
  const p = await prisma.cmsPost.findFirst({
    where: { id, deletedAt: null },
    select: { id: true, kind: true, slug: true, title: true, summary: true, body: true, status: true, publishAt: true, expiresAt: true, eventStartsAt: true, eventEndsAt: true, eventLocation: true, coverFileId: true, isPinned: true, publishedAt: true, version: true, updatedAt: true },
  });
  if (!p) throw new NotFoundError(POST_NOT_FOUND);
  return p;
}

// ───────────────────────────── posts: writes ─────────────────────────────

async function postTimes(input: Pick<CreatePostInput, "publishAt" | "expiresAt" | "eventStartsAt" | "eventEndsAt" | "eventLocation">, kind: string) {
  const tz = await getSchoolTimezone();
  const t = {
    publishAt: schoolInstant(input.publishAt, tz, "display start"),
    expiresAt: schoolInstant(input.expiresAt, tz, "display end"),
    eventStartsAt: schoolInstant(input.eventStartsAt, tz, "event start"),
    eventEndsAt: schoolInstant(input.eventEndsAt, tz, "event end"),
    eventLocation: orNull(input.eventLocation),
  };
  if (t.publishAt && t.expiresAt && t.expiresAt <= t.publishAt) throw new ValidationError("The end of the display period must be after its start.");
  const e = eventFieldsError(kind, t);
  if (e) throw new ValidationError(e);
  return t;
}

export async function createPost(ctx: AuthContext, input: CreatePostInput): Promise<{ id: string; slug: string }> {
  need(ctx, "cms.edit");
  await enforce(RULES.cmsWrite, ctx.userId);
  const t = await postTimes(input, input.kind);
  const base = slugify(input.title, 110);
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      return await write(async (tx) => {
        const slug = await freeSlug(tx, input.kind, base);
        const p = await tx.cmsPost.create({
          data: { kind: input.kind, slug, title: input.title, summary: orNull(input.summary), body: input.body, isPinned: input.isPinned, createdById: ctx.userId, ...t },
          select: { id: true, slug: true },
        });
        await audit(tx, actorOf(ctx), { action: "cms.post.create", entityType: "CmsPost", entityId: p.id, after: { kind: input.kind, slug, title: input.title } });
        return p;
      });
    } catch (e) {
      if (!isUniqueViolationOf(e, POST_SLUG_KEY)) throw e; // a concurrent create took the slug: pick the next one
    }
  }
  throw new ConflictError("Couldn't create a unique web address for this title. Change the title slightly and try again.");
}

/** Pure-ish: the first free "<base>", "<base>-2", … among live posts of a kind. */
async function freeSlug(tx: Tx, kind: Kind, base: string): Promise<string> {
  const taken = new Set((await tx.cmsPost.findMany({ where: { kind, deletedAt: null, slug: { startsWith: base } }, select: { slug: true }, take: 1000 })).map((r) => r.slug));
  if (!taken.has(base)) return base;
  for (let n = 2; n < 1000; n++) if (!taken.has(`${base}-${n}`)) return `${base}-${n}`;
  throw new ConflictError("Too many posts share this title. Change the title slightly and try again.");
}

/** mode "edit": requiredToEdit(status); mode "publish": cms.publish only (approvers such as the Principal don't edit). */
async function lockPost(tx: Tx, ctx: AuthContext, id: string, version: number, mode: "edit" | "publish" = "edit") {
  const [row] = await tx.$queryRaw<{ id: string; version: number; status: string }[]>`SELECT id, version, status::text AS status FROM cms_post WHERE id = ${id} AND deleted_at IS NULL FOR UPDATE`;
  if (!row) throw new NotFoundError(POST_NOT_FOUND);
  assertVersion(row.version, version, "post");
  if (mode === "publish") need(ctx, "cms.publish");
  else need(ctx, ...requiredToEdit(row.status));
  return tx.cmsPost.findUniqueOrThrow({ where: { id }, select: { id: true, kind: true, slug: true, title: true, status: true, publishAt: true, expiresAt: true, coverFileId: true } });
}

export async function updatePost(ctx: AuthContext, input: UpdatePostInput) {
  need(ctx, "cms.edit");
  const peek = await prisma.cmsPost.findFirst({ where: { id: input.id, deletedAt: null }, select: { kind: true } });
  if (!peek) throw new NotFoundError(POST_NOT_FOUND);
  const t = await postTimes(input, peek.kind);
  await write(async (tx) => {
    const p = await lockPost(tx, ctx, input.id, input.version);
    if (p.status === "PUBLISHED" && !t.publishAt) throw new ValidationError("A published post needs a display start. Keep the date or archive the post.");
    await tx.cmsPost.update({ where: { id: p.id }, data: { title: input.title, summary: orNull(input.summary), body: input.body, isPinned: input.isPinned, ...t, version: { increment: 1 } } });
    await audit(tx, actorOf(ctx), { action: "cms.post.update", entityType: "CmsPost", entityId: p.id, before: { title: p.title, status: p.status }, after: { title: input.title } });
  });
  invalidateCmsArea("posts");
}

export async function publishPost(ctx: AuthContext, input: RecordRefInput): Promise<{ scheduled: boolean }> {
  need(ctx, "cms.publish");
  const r = await write(async (tx) => {
    const p = await lockPost(tx, ctx, input.id, input.version, "publish");
    if (p.status === "PUBLISHED") throw new ConflictError("This post is already published.");
    const now = new Date();
    const w = publishWindow(p.publishAt, p.expiresAt, now);
    if ("error" in w) throw new ValidationError(w.error);
    if (p.coverFileId && !(await livePublicFileIds(tx, [p.coverFileId], ["cms.image"])).has(p.coverFileId)) throw new ValidationError("The cover image is missing. Choose it again or remove it, then publish.");
    await tx.cmsPost.update({ where: { id: p.id }, data: { status: "PUBLISHED", publishAt: w.publishAt, publishedAt: now, publishedById: ctx.userId, version: { increment: 1 } } });
    await audit(tx, actorOf(ctx), { action: "cms.post.publish", entityType: "CmsPost", entityId: p.id, after: { kind: p.kind, slug: p.slug, publishAt: w.publishAt.toISOString(), expiresAt: w.expiresAt?.toISOString() ?? null } });
    return { scheduled: w.publishAt > now };
  });
  invalidateCmsArea("posts");
  return r;
}

export async function archivePost(ctx: AuthContext, input: RecordRefInput) {
  need(ctx, "cms.publish");
  await write(async (tx) => {
    const p = await lockPost(tx, ctx, input.id, input.version, "publish");
    if (p.status !== "PUBLISHED") throw new ConflictError("Only a published post can be archived.");
    await tx.cmsPost.update({ where: { id: p.id }, data: { status: "ARCHIVED", version: { increment: 1 } } });
    await audit(tx, actorOf(ctx), { action: "cms.post.archive", entityType: "CmsPost", entityId: p.id, after: { slug: p.slug } });
  });
  invalidateCmsArea("posts");
}

/** Soft delete (drafts: cms.edit; anything that was public: cms.publish). The cover file is retired with it. */
export async function deletePost(ctx: AuthContext, input: RecordRefInput) {
  need(ctx, "cms.edit");
  await write(async (tx) => {
    const p = await lockPost(tx, ctx, input.id, input.version);
    await tx.cmsPost.update({ where: { id: p.id }, data: { deletedAt: new Date(), coverFileId: null, version: { increment: 1 } } });
    if (p.coverFileId) await retireStoredFile(tx, ctx, p.coverFileId);
    await audit(tx, actorOf(ctx), { action: "cms.post.delete", entityType: "CmsPost", entityId: p.id, before: { slug: p.slug, status: p.status } });
  });
  invalidateCmsArea("posts");
}

/** Adds or replaces the cover image (re-encoded to WebP, metadata dropped) — upload route only. */
export async function setPostCover(ctx: AuthContext, input: RecordRefInput, file: { bytes: Uint8Array; fileName: string }) {
  need(ctx, "cms.edit");
  const peek = await prisma.cmsPost.findFirst({ where: { id: input.id, deletedAt: null }, select: { status: true } });
  if (!peek) throw new NotFoundError(POST_NOT_FOUND);
  need(ctx, ...requiredToEdit(peek.status)); // before any blob is written
  const image = await processCmsImage(file.bytes);
  const prepared: PreparedUpload = await prepareUpload(ctx, "cms.image", image.bytes, webpName(file.fileName), { type: "CmsImage", id: input.id });
  try {
    await write(async (tx) => {
      const p = await lockPost(tx, ctx, input.id, input.version);
      const stored = await recordUpload(tx, ctx, prepared);
      await tx.cmsPost.update({ where: { id: p.id }, data: { coverFileId: stored.id, version: { increment: 1 } } });
      if (p.coverFileId) await retireStoredFile(tx, ctx, p.coverFileId);
      await audit(tx, actorOf(ctx), { action: p.coverFileId ? "cms.post.cover_replace" : "cms.post.cover_add", entityType: "CmsPost", entityId: p.id, after: { fileId: stored.id, width: image.width, height: image.height } });
    });
  } catch (e) {
    await discardUpload(prepared);
    throw e;
  }
  invalidateCmsArea("posts");
}

export async function removePostCover(ctx: AuthContext, input: RecordRefInput) {
  need(ctx, "cms.edit");
  await write(async (tx) => {
    const p = await lockPost(tx, ctx, input.id, input.version);
    if (!p.coverFileId) throw new NotFoundError("This post has no cover image.");
    await tx.cmsPost.update({ where: { id: p.id }, data: { coverFileId: null, version: { increment: 1 } } });
    await retireStoredFile(tx, ctx, p.coverFileId);
    await audit(tx, actorOf(ctx), { action: "cms.post.cover_remove", entityType: "CmsPost", entityId: p.id });
  });
  invalidateCmsArea("posts");
}

/** Pure: the stored name of a re-encoded image ("Sports day.JPG" → "Sports day.webp"). */
export function webpName(name: string): string {
  const base = (name.split(/[\\/]/).pop() ?? "").replace(/\.[A-Za-z0-9]{1,5}$/, "").trim() || "image";
  return `${base.slice(0, 190)}.webp`;
}

// ───────────────────────────── downloads ─────────────────────────────

export async function listDownloadsForEdit(ctx: AuthContext) {
  need(ctx, "cms.read");
  return prisma.cmsDownload.findMany({
    where: { deletedAt: null },
    orderBy: [{ sortOrder: "asc" }, { title: "asc" }],
    take: 200,
    select: { id: true, title: true, description: true, category: true, fileId: true, status: true, publishAt: true, expiresAt: true, sortOrder: true, version: true, updatedAt: true, file: { select: { sizeBytes: true, originalName: true } } },
  });
}

async function downloadTimes(input: Pick<DownloadFieldsInput, "publishAt" | "expiresAt">) {
  const tz = await getSchoolTimezone();
  const t = { publishAt: schoolInstant(input.publishAt, tz, "display start"), expiresAt: schoolInstant(input.expiresAt, tz, "display end") };
  if (t.publishAt && t.expiresAt && t.expiresAt <= t.publishAt) throw new ValidationError("The end of the display period must be after its start.");
  return t;
}

/** A new DRAFT download with its PDF, in one go (upload route). The row id is generated first so the file names it. */
export async function createDownload(ctx: AuthContext, input: DownloadFieldsInput, file: { bytes: Uint8Array; fileName: string }): Promise<{ id: string }> {
  need(ctx, "cms.edit");
  await enforce(RULES.cmsWrite, ctx.userId);
  const t = await downloadTimes(input);
  const id = randomUUID().replace(/-/g, ""); // same id style as admission documents (owner id fixed before the upload)
  const prepared = await prepareUpload(ctx, "cms.download", file.bytes, file.fileName, { type: "CmsDownload", id });
  try {
    await write(async (tx) => {
      const stored = await recordUpload(tx, ctx, prepared);
      const max = await tx.cmsDownload.aggregate({ where: { deletedAt: null }, _max: { sortOrder: true } });
      await tx.cmsDownload.create({ data: { id, title: input.title, description: orNull(input.description), category: orNull(input.category), fileId: stored.id, sortOrder: (max._max.sortOrder ?? -1) + 1, createdById: ctx.userId, ...t } });
      await audit(tx, actorOf(ctx), { action: "cms.download.create", entityType: "CmsDownload", entityId: id, after: { title: input.title, fileId: stored.id, sizeBytes: prepared.sizeBytes } });
    });
  } catch (e) {
    await discardUpload(prepared);
    throw e;
  }
  invalidateCmsArea("downloads");
  return { id };
}

/** mode "edit": requiredToEdit(status); mode "publish": cms.publish only (approvers such as the Principal don't edit). */
async function lockDownload(tx: Tx, ctx: AuthContext, id: string, version: number, mode: "edit" | "publish" = "edit") {
  const [row] = await tx.$queryRaw<{ id: string; version: number; status: string }[]>`SELECT id, version, status::text AS status FROM cms_download WHERE id = ${id} AND deleted_at IS NULL FOR UPDATE`;
  if (!row) throw new NotFoundError(DOWNLOAD_NOT_FOUND);
  assertVersion(row.version, version, "download");
  if (mode === "publish") need(ctx, "cms.publish");
  else need(ctx, ...requiredToEdit(row.status));
  return tx.cmsDownload.findUniqueOrThrow({ where: { id }, select: { id: true, title: true, status: true, publishAt: true, expiresAt: true, fileId: true } });
}

export async function updateDownload(ctx: AuthContext, input: UpdateDownloadInput) {
  need(ctx, "cms.edit");
  const t = await downloadTimes(input);
  await write(async (tx) => {
    const d = await lockDownload(tx, ctx, input.id, input.version);
    if (d.status === "PUBLISHED" && !t.publishAt) throw new ValidationError("A published download needs a display start. Keep the date or archive it.");
    await tx.cmsDownload.update({ where: { id: d.id }, data: { title: input.title, description: orNull(input.description), category: orNull(input.category), ...t, version: { increment: 1 } } });
    await audit(tx, actorOf(ctx), { action: "cms.download.update", entityType: "CmsDownload", entityId: d.id, before: { title: d.title }, after: { title: input.title } });
  });
  invalidateCmsArea("downloads");
}

export async function publishDownload(ctx: AuthContext, input: RecordRefInput) {
  need(ctx, "cms.publish");
  await write(async (tx) => {
    const d = await lockDownload(tx, ctx, input.id, input.version, "publish");
    if (d.status === "PUBLISHED") throw new ConflictError("This download is already published.");
    const now = new Date();
    const w = publishWindow(d.publishAt, d.expiresAt, now);
    if ("error" in w) throw new ValidationError(w.error);
    if (!(await livePublicFileIds(tx, [d.fileId], ["cms.download"])).has(d.fileId)) throw new ValidationError("The file of this download is missing. Delete it and upload the file again.");
    await tx.cmsDownload.update({ where: { id: d.id }, data: { status: "PUBLISHED", publishAt: w.publishAt, publishedAt: now, publishedById: ctx.userId, version: { increment: 1 } } });
    await audit(tx, actorOf(ctx), { action: "cms.download.publish", entityType: "CmsDownload", entityId: d.id, after: { publishAt: w.publishAt.toISOString(), expiresAt: w.expiresAt?.toISOString() ?? null } });
  });
  invalidateCmsArea("downloads");
}

export async function archiveDownload(ctx: AuthContext, input: RecordRefInput) {
  need(ctx, "cms.publish");
  await write(async (tx) => {
    const d = await lockDownload(tx, ctx, input.id, input.version, "publish");
    if (d.status !== "PUBLISHED") throw new ConflictError("Only a published download can be archived.");
    await tx.cmsDownload.update({ where: { id: d.id }, data: { status: "ARCHIVED", version: { increment: 1 } } });
    await audit(tx, actorOf(ctx), { action: "cms.download.archive", entityType: "CmsDownload", entityId: d.id });
  });
  invalidateCmsArea("downloads");
}

/** Soft delete; the PDF is retired (the row keeps its file id: the column is NOT NULL). */
export async function deleteDownload(ctx: AuthContext, input: RecordRefInput) {
  need(ctx, "cms.edit");
  await write(async (tx) => {
    const d = await lockDownload(tx, ctx, input.id, input.version);
    await tx.cmsDownload.update({ where: { id: d.id }, data: { deletedAt: new Date(), version: { increment: 1 } } });
    await retireStoredFile(tx, ctx, d.fileId);
    await audit(tx, actorOf(ctx), { action: "cms.download.delete", entityType: "CmsDownload", entityId: d.id, before: { title: d.title, status: d.status } });
  });
  invalidateCmsArea("downloads");
}
