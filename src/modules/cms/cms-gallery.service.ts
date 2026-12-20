import { randomUUID } from "node:crypto";
import { audit } from "@/lib/audit";
import { prisma, type Tx } from "@/lib/db";
import { isUniqueViolationOf } from "@/lib/db-errors";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/errors";
import { processCmsImage } from "@/lib/images/photo";
import { enforce, RULES } from "@/lib/rate-limit";
import type { AuthContext } from "@/lib/rbac/authorize";
import { discardUpload, livePublicFileIds, prepareUpload, recordUpload, retireStoredFile } from "@/modules/files/files.service";
import { getSchoolTimezone } from "@/modules/settings/settings.public";
import { actorOf, assertVersion, need, orNull, schoolInstant, write } from "./cms.common";
import { invalidateCmsArea } from "./cms.public";
import { isPermutation, MENU_MAX_ITEMS_PER_LOCATION, menuParentError, moveItem, nextSortOrder, requiredToEdit, slugify } from "./cms.rules";
import type { AlbumFieldsInput, ImageMetaInput, ImageRefInput, MenuItemInput, RecordRefInput, ReorderImagesInput, UpdateAlbumInput, UpdateMenuItemInput } from "./cms.schemas";
import { isSafeHref } from "@/lib/rich-text";
import { webpName } from "./cms-posts.service";

/**
 * Phase 8B-M2 — photo gallery (albums of PUBLIC WebP images) and header / footer menus (PHASE_8_PLAN §2.3, P8-O7).
 * Albums follow the post rules (drafts cms.edit; published or archived also cms.publish). Images are public only
 * while their album is published (file gate). Menus change the live site at once, so every menu write needs
 * cms.publish (P8-O7), and is audited.
 */
const ALBUM_SLUG_KEY = { index: "cms_gallery_album_live_slug_key", fields: ["slug"] };
const ALBUM_NOT_FOUND = "Album not found.";
const MAX_IMAGES = 500;

// ───────────────────────────── albums: reads ─────────────────────────────

export async function listAlbumsForEdit(ctx: AuthContext, page = 1) {
  need(ctx, "cms.read");
  const p = Math.max(1, Math.min(page, 1000));
  const where = { deletedAt: null };
  const [rows, total] = await Promise.all([
    prisma.cmsGalleryAlbum.findMany({
      where,
      orderBy: [{ updatedAt: "desc" }, { id: "asc" }],
      skip: (p - 1) * 25,
      take: 25,
      select: { id: true, slug: true, title: true, status: true, publishAt: true, occasionOn: true, version: true, updatedAt: true, _count: { select: { images: true } } },
    }),
    prisma.cmsGalleryAlbum.count({ where }),
  ]);
  return { rows, total, page: p, pageSize: 25 };
}

export async function getAlbumForEdit(ctx: AuthContext, id: string) {
  need(ctx, "cms.read");
  const a = await prisma.cmsGalleryAlbum.findFirst({
    where: { id, deletedAt: null },
    select: {
      id: true, slug: true, title: true, description: true, occasionOn: true, status: true, publishAt: true, publishedAt: true, version: true,
      images: { orderBy: [{ sortOrder: "asc" }, { id: "asc" }], take: MAX_IMAGES, select: { id: true, fileId: true, altText: true, caption: true, sortOrder: true } },
    },
  });
  if (!a) throw new NotFoundError(ALBUM_NOT_FOUND);
  return a;
}

/**
 * Phase 8B-M3 — photos a page banner may use: gallery photos (PUBLIC cms.image files, already described). Newest
 * albums first, at most 60. Publishing the page re-checks each image (livePublicFileIds).
 */
export async function listPickableImages(ctx: AuthContext) {
  need(ctx, "cms.read");
  const rows = await prisma.cmsGalleryImage.findMany({
    where: { album: { deletedAt: null }, file: { deletedAt: null } },
    orderBy: [{ album: { updatedAt: "desc" } }, { sortOrder: "asc" }, { id: "asc" }],
    take: 60,
    select: { fileId: true, altText: true, album: { select: { title: true } } },
  });
  return rows.map((r) => ({ fileId: r.fileId, altText: r.altText, albumTitle: r.album.title }));
}

// ───────────────────────────── albums: writes ─────────────────────────────

async function albumFields(input: AlbumFieldsInput) {
  const tz = await getSchoolTimezone();
  return {
    title: input.title,
    description: orNull(input.description),
    occasionOn: input.occasionOn ? new Date(`${input.occasionOn}T00:00:00Z`) : null,
    publishAt: schoolInstant(input.publishAt, tz, "display start"),
  };
}

export async function createAlbum(ctx: AuthContext, input: AlbumFieldsInput): Promise<{ id: string; slug: string }> {
  need(ctx, "cms.edit");
  await enforce(RULES.cmsWrite, ctx.userId);
  const f = await albumFields(input);
  const base = slugify(input.title, 110);
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      return await write(async (tx) => {
        const taken = new Set((await tx.cmsGalleryAlbum.findMany({ where: { deletedAt: null, slug: { startsWith: base } }, select: { slug: true }, take: 1000 })).map((r) => r.slug));
        let slug = base;
        for (let n = 2; taken.has(slug); n++) {
          if (n > 999) throw new ConflictError("Too many albums share this title. Change the title slightly.");
          slug = `${base}-${n}`;
        }
        const a = await tx.cmsGalleryAlbum.create({ data: { ...f, slug, createdById: ctx.userId }, select: { id: true, slug: true } });
        await audit(tx, actorOf(ctx), { action: "cms.album.create", entityType: "CmsGalleryAlbum", entityId: a.id, after: { slug, title: input.title } });
        return a;
      });
    } catch (e) {
      if (!isUniqueViolationOf(e, ALBUM_SLUG_KEY)) throw e;
    }
  }
  throw new ConflictError("Couldn't create a unique web address for this title. Change the title slightly and try again.");
}

/** mode "edit": requiredToEdit(status); mode "publish": cms.publish only (approvers such as the Principal don't edit). */
async function lockAlbum(tx: Tx, ctx: AuthContext, id: string, version: number, mode: "edit" | "publish" = "edit") {
  const [row] = await tx.$queryRaw<{ id: string; version: number; status: string }[]>`SELECT id, version, status::text AS status FROM cms_gallery_album WHERE id = ${id} AND deleted_at IS NULL FOR UPDATE`;
  if (!row) throw new NotFoundError(ALBUM_NOT_FOUND);
  assertVersion(row.version, version, "album");
  if (mode === "publish") need(ctx, "cms.publish");
  else need(ctx, ...requiredToEdit(row.status));
  return tx.cmsGalleryAlbum.findUniqueOrThrow({ where: { id }, select: { id: true, slug: true, title: true, status: true, publishAt: true } });
}

const bump = (tx: Tx, id: string) => tx.cmsGalleryAlbum.update({ where: { id }, data: { version: { increment: 1 } } });

export async function updateAlbum(ctx: AuthContext, input: UpdateAlbumInput) {
  need(ctx, "cms.edit");
  const f = await albumFields(input);
  await write(async (tx) => {
    const a = await lockAlbum(tx, ctx, input.id, input.version);
    if (a.status === "PUBLISHED" && !f.publishAt) throw new ValidationError("A published album needs a display start.");
    await tx.cmsGalleryAlbum.update({ where: { id: a.id }, data: { ...f, version: { increment: 1 } } });
    await audit(tx, actorOf(ctx), { action: "cms.album.update", entityType: "CmsGalleryAlbum", entityId: a.id, before: { title: a.title }, after: { title: input.title } });
  });
  invalidateCmsArea("gallery");
}

export async function publishAlbum(ctx: AuthContext, input: RecordRefInput) {
  need(ctx, "cms.publish");
  await write(async (tx) => {
    const a = await lockAlbum(tx, ctx, input.id, input.version, "publish");
    if (a.status === "PUBLISHED") throw new ConflictError("This album is already published.");
    const images = await tx.cmsGalleryImage.findMany({ where: { albumId: a.id }, select: { fileId: true } });
    if (images.length === 0) throw new ValidationError("Add at least one photo before publishing the album.");
    const live = await livePublicFileIds(tx, images.map((i) => i.fileId), ["cms.image"]);
    if (images.some((i) => !live.has(i.fileId))) throw new ValidationError("A photo in this album is missing. Remove it, then publish.");
    const now = new Date();
    const publishAt = a.publishAt ?? now;
    await tx.cmsGalleryAlbum.update({ where: { id: a.id }, data: { status: "PUBLISHED", publishAt, publishedAt: now, publishedById: ctx.userId, version: { increment: 1 } } });
    await audit(tx, actorOf(ctx), { action: "cms.album.publish", entityType: "CmsGalleryAlbum", entityId: a.id, after: { slug: a.slug, images: images.length, publishAt: publishAt.toISOString() } });
  });
  invalidateCmsArea("gallery");
}

export async function archiveAlbum(ctx: AuthContext, input: RecordRefInput) {
  need(ctx, "cms.publish");
  await write(async (tx) => {
    const a = await lockAlbum(tx, ctx, input.id, input.version, "publish");
    if (a.status !== "PUBLISHED") throw new ConflictError("Only a published album can be archived.");
    await tx.cmsGalleryAlbum.update({ where: { id: a.id }, data: { status: "ARCHIVED", version: { increment: 1 } } });
    await audit(tx, actorOf(ctx), { action: "cms.album.archive", entityType: "CmsGalleryAlbum", entityId: a.id });
  });
  invalidateCmsArea("gallery");
}

/** Soft delete; every photo file is retired (the image rows stay with the deleted album). */
export async function deleteAlbum(ctx: AuthContext, input: RecordRefInput) {
  need(ctx, "cms.edit");
  await write(async (tx) => {
    const a = await lockAlbum(tx, ctx, input.id, input.version);
    const images = await tx.cmsGalleryImage.findMany({ where: { albumId: a.id }, select: { fileId: true } });
    await tx.cmsGalleryAlbum.update({ where: { id: a.id }, data: { deletedAt: new Date(), version: { increment: 1 } } });
    for (const i of images) await retireStoredFile(tx, ctx, i.fileId);
    await audit(tx, actorOf(ctx), { action: "cms.album.delete", entityType: "CmsGalleryAlbum", entityId: a.id, before: { slug: a.slug, status: a.status, images: images.length } });
  });
  invalidateCmsArea("gallery");
}

/** One photo (re-encoded to WebP, metadata dropped) — upload route only. Alt text is required (accessibility). */
export async function addAlbumImage(ctx: AuthContext, input: RecordRefInput & { altText: string; caption?: string }, file: { bytes: Uint8Array; fileName: string }): Promise<{ id: string }> {
  need(ctx, "cms.edit");
  const altText = input.altText.trim();
  if (!altText || altText.length > 200) throw new ValidationError("Describe the photo for screen readers (up to 200 characters).");
  const peek = await prisma.cmsGalleryAlbum.findFirst({ where: { id: input.id, deletedAt: null }, select: { status: true, _count: { select: { images: true } } } });
  if (!peek) throw new NotFoundError(ALBUM_NOT_FOUND);
  need(ctx, ...requiredToEdit(peek.status));
  if (peek._count.images >= MAX_IMAGES) throw new ValidationError(`An album can hold at most ${MAX_IMAGES} photos.`);
  const image = await processCmsImage(file.bytes);
  const imageId = randomUUID().replace(/-/g, "");
  const prepared = await prepareUpload(ctx, "cms.image", image.bytes, webpName(file.fileName), { type: "CmsImage", id: imageId });
  try {
    await write(async (tx) => {
      const a = await lockAlbum(tx, ctx, input.id, input.version);
      const existing = await tx.cmsGalleryImage.findMany({ where: { albumId: a.id }, select: { sortOrder: true } });
      if (existing.length >= MAX_IMAGES) throw new ValidationError(`An album can hold at most ${MAX_IMAGES} photos.`);
      const stored = await recordUpload(tx, ctx, prepared);
      await tx.cmsGalleryImage.create({ data: { id: imageId, albumId: a.id, fileId: stored.id, altText, caption: orNull(input.caption), sortOrder: nextSortOrder(existing) } });
      await bump(tx, a.id);
      await audit(tx, actorOf(ctx), { action: "cms.album.image_add", entityType: "CmsGalleryAlbum", entityId: a.id, after: { imageId, fileId: stored.id, width: image.width, height: image.height } });
    });
  } catch (e) {
    await discardUpload(prepared);
    throw e;
  }
  invalidateCmsArea("gallery");
  return { id: imageId };
}

export async function updateAlbumImage(ctx: AuthContext, input: ImageMetaInput) {
  need(ctx, "cms.edit");
  await write(async (tx) => {
    const a = await lockAlbum(tx, ctx, input.albumId, input.version);
    const r = await tx.cmsGalleryImage.updateMany({ where: { id: input.imageId, albumId: a.id }, data: { altText: input.altText, caption: orNull(input.caption) } });
    if (r.count !== 1) throw new NotFoundError("Photo not found.");
    await bump(tx, a.id);
    await audit(tx, actorOf(ctx), { action: "cms.album.image_update", entityType: "CmsGalleryAlbum", entityId: a.id, after: { imageId: input.imageId } });
  });
  invalidateCmsArea("gallery");
}

export async function removeAlbumImage(ctx: AuthContext, input: ImageRefInput) {
  need(ctx, "cms.edit");
  await write(async (tx) => {
    const a = await lockAlbum(tx, ctx, input.albumId, input.version);
    const img = await tx.cmsGalleryImage.findFirst({ where: { id: input.imageId, albumId: a.id }, select: { id: true, fileId: true } });
    if (!img) throw new NotFoundError("Photo not found.");
    if (a.status === "PUBLISHED" && (await tx.cmsGalleryImage.count({ where: { albumId: a.id } })) === 1) throw new ConflictError("A published album needs at least one photo. Archive the album instead.");
    await tx.cmsGalleryImage.delete({ where: { id: img.id } });
    await retireStoredFile(tx, ctx, img.fileId);
    await bump(tx, a.id);
    await audit(tx, actorOf(ctx), { action: "cms.album.image_remove", entityType: "CmsGalleryAlbum", entityId: a.id, before: { imageId: img.id, fileId: img.fileId } });
  });
  invalidateCmsArea("gallery");
}

export async function reorderAlbumImages(ctx: AuthContext, input: ReorderImagesInput) {
  need(ctx, "cms.edit");
  await write(async (tx) => {
    const a = await lockAlbum(tx, ctx, input.albumId, input.version);
    const current = await tx.cmsGalleryImage.findMany({ where: { albumId: a.id }, select: { id: true } });
    if (!isPermutation(input.ids, current.map((c) => c.id))) throw new ConflictError("The photos changed while you were reordering. Reload the album and try again.");
    for (const [i, id] of input.ids.entries()) await tx.cmsGalleryImage.update({ where: { id }, data: { sortOrder: i } });
    await bump(tx, a.id);
    await audit(tx, actorOf(ctx), { action: "cms.album.image_reorder", entityType: "CmsGalleryAlbum", entityId: a.id, after: { count: input.ids.length } });
  });
  invalidateCmsArea("gallery");
}

// ───────────────────────────── menus (cms.publish, P8-O7) ─────────────────────────────

export async function listMenuForEdit(ctx: AuthContext, location: "HEADER" | "FOOTER") {
  need(ctx, "cms.read");
  return prisma.cmsMenuItem.findMany({
    where: { location },
    orderBy: [{ sortOrder: "asc" }, { id: "asc" }],
    take: 200,
    select: { id: true, parentId: true, label: true, href: true, sortOrder: true, isVisible: true, openInNewTab: true },
  });
}

/** Serializes menu writes per location (advisory transaction lock) so ordering and the item cap stay consistent. */
async function lockMenu(tx: Tx, location: string) {
  await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${`cms_menu:${location}`}))::text AS locked`;
}

function assertHref(href: string) {
  if (!isSafeHref(href)) throw new ValidationError("Use a page path such as /admissions, or an https:, mailto: or tel: link.");
}

async function checkParent(tx: Tx, location: string, parentId: string | null, selfId?: string) {
  if (parentId && parentId === selfId) throw new ValidationError("A menu item can't be its own parent.");
  const parent = parentId ? await tx.cmsMenuItem.findUnique({ where: { id: parentId }, select: { location: true, parentId: true } }) : null;
  const err = menuParentError(parent, location, !!parentId);
  if (err) throw new ValidationError(err);
  if (selfId && parentId && (await tx.cmsMenuItem.count({ where: { parentId: selfId } })) > 0) throw new ValidationError("This item has sub-items, so it must stay at the top level.");
}

export async function createMenuItem(ctx: AuthContext, input: MenuItemInput): Promise<{ id: string }> {
  need(ctx, "cms.publish");
  assertHref(input.href);
  const parentId = input.parentId || null;
  const r = await write(async (tx) => {
    await lockMenu(tx, input.location);
    await checkParent(tx, input.location, parentId);
    const siblings = await tx.cmsMenuItem.findMany({ where: { location: input.location }, select: { sortOrder: true, parentId: true } });
    if (siblings.length >= MENU_MAX_ITEMS_PER_LOCATION) throw new ValidationError(`A menu can have at most ${MENU_MAX_ITEMS_PER_LOCATION} items.`);
    const m = await tx.cmsMenuItem.create({
      data: { location: input.location, parentId, label: input.label, href: input.href, isVisible: input.isVisible, openInNewTab: input.openInNewTab, sortOrder: nextSortOrder(siblings.filter((s) => s.parentId === parentId)) },
      select: { id: true },
    });
    await audit(tx, actorOf(ctx), { action: "cms.menu.create", entityType: "CmsMenuItem", entityId: m.id, after: { location: input.location, label: input.label, href: input.href } });
    return m;
  });
  invalidateCmsArea("menu");
  return r;
}

export async function updateMenuItem(ctx: AuthContext, input: UpdateMenuItemInput) {
  need(ctx, "cms.publish");
  assertHref(input.href);
  const parentId = input.parentId || null;
  await write(async (tx) => {
    const cur = await tx.cmsMenuItem.findUnique({ where: { id: input.id }, select: { location: true, label: true, href: true, parentId: true } });
    if (!cur) throw new NotFoundError("Menu item not found.");
    await lockMenu(tx, cur.location);
    await checkParent(tx, cur.location, parentId, input.id);
    const order = parentId !== cur.parentId ? { sortOrder: nextSortOrder(await tx.cmsMenuItem.findMany({ where: { location: cur.location, parentId }, select: { sortOrder: true } })) } : {};
    await tx.cmsMenuItem.update({ where: { id: input.id }, data: { parentId, label: input.label, href: input.href, isVisible: input.isVisible, openInNewTab: input.openInNewTab, ...order } });
    await audit(tx, actorOf(ctx), { action: "cms.menu.update", entityType: "CmsMenuItem", entityId: input.id, before: { label: cur.label, href: cur.href }, after: { label: input.label, href: input.href } });
  });
  invalidateCmsArea("menu");
}

/** Removes an item; its sub-items go with it (FK CASCADE), and the audit row records how many. */
export async function deleteMenuItem(ctx: AuthContext, input: { id: string }) {
  need(ctx, "cms.publish");
  await write(async (tx) => {
    const cur = await tx.cmsMenuItem.findUnique({ where: { id: input.id }, select: { location: true, label: true, href: true, _count: { select: { children: true } } } });
    if (!cur) throw new NotFoundError("Menu item not found.");
    await lockMenu(tx, cur.location);
    await tx.cmsMenuItem.delete({ where: { id: input.id } });
    await audit(tx, actorOf(ctx), { action: "cms.menu.delete", entityType: "CmsMenuItem", entityId: input.id, before: { label: cur.label, href: cur.href, children: cur._count.children } });
  });
  invalidateCmsArea("menu");
}

/** Mobile reorder buttons: swaps an item with its neighbour among its siblings (same parent). */
export async function moveMenuItem(ctx: AuthContext, input: { id: string; direction: "up" | "down" }) {
  need(ctx, "cms.publish");
  await write(async (tx) => {
    const cur = await tx.cmsMenuItem.findUnique({ where: { id: input.id }, select: { location: true, parentId: true } });
    if (!cur) throw new NotFoundError("Menu item not found.");
    await lockMenu(tx, cur.location);
    const siblings = await tx.cmsMenuItem.findMany({ where: { location: cur.location, parentId: cur.parentId }, orderBy: [{ sortOrder: "asc" }, { id: "asc" }], select: { id: true } });
    const order = moveItem(siblings.map((s) => s.id), input.id, input.direction);
    for (const [i, id] of order.entries()) await tx.cmsMenuItem.update({ where: { id }, data: { sortOrder: i } });
    await audit(tx, actorOf(ctx), { action: "cms.menu.move", entityType: "CmsMenuItem", entityId: input.id, after: { direction: input.direction } });
  });
  invalidateCmsArea("menu");
}
