import { Prisma } from "@/generated/prisma/client";
import { audit } from "@/lib/audit";
import { prisma, type Tx } from "@/lib/db";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/errors";
import type { AuthContext } from "@/lib/rbac/authorize";
import { livePublicFileIds } from "@/modules/files/files.service";
import { actorOf, need, write } from "./cms.common";
import { invalidatePublishedPage } from "./cms.public";
import { isPermutation, nextSortOrder, SYSTEM_PAGES } from "./cms.rules";
import type { AddSectionInput, PageRefInput, ReorderSectionsInput, SectionRefInput, UpdatePageMetaInput, UpdateSectionInput } from "./cms.schemas";
import { parseSectionContent, sectionFileIds, type SectionType } from "./sections";

/**
 * Phase 8B-M1 — website pages and their sections (PHASE_8_PLAN §2.3, P8-O6).
 *
 * Editors (`cms.edit`) change DRAFT sections; publishing (`cms.publish`) re-validates every visible section and copies
 * the page into `cms_page.published` — the only thing the public site reads. Every write locks the page row
 * (FOR UPDATE), checks its version (optimistic concurrency, one token for the page and its sections), increments it,
 * and is audited in the same transaction. Section content is never written to the audit log (it can be long; the
 * snapshot version identifies what went live).
 */
export const CMS_IMAGE_PURPOSES = ["cms.image"] as const;
const MAX_SECTIONS = 30;
const NOT_FOUND = "Page not found.";


export type PublishedSnapshot = { title: string; description: string | null; sections: { type: SectionType; content: unknown }[] };

// ───────────────────────────── reads (ERP) ─────────────────────────────

export async function listPages(ctx: AuthContext) {
  need(ctx, "cms.read");
  const rows = await prisma.cmsPage.findMany({
    where: { deletedAt: null },
    orderBy: [{ isSystem: "desc" }, { slug: "asc" }],
    take: 100,
    select: { id: true, slug: true, title: true, isSystem: true, publishedAt: true, publishedVersion: true, updatedAt: true, version: true },
  });
  return rows;
}

export async function getPageForEdit(ctx: AuthContext, id: string) {
  need(ctx, "cms.read");
  const page = await prisma.cmsPage.findFirst({
    where: { id, deletedAt: null },
    select: {
      id: true, slug: true, title: true, description: true, isSystem: true, version: true, published: true, publishedAt: true, publishedVersion: true,
      sections: { orderBy: [{ sortOrder: "asc" }, { id: "asc" }], select: { id: true, type: true, sortOrder: true, isVisible: true, content: true } },
    },
  });
  if (!page) throw new NotFoundError(NOT_FOUND);
  const draft = snapshotOf(page, page.sections);
  return { ...page, hasUnpublishedChanges: !page.published || canonical(page.published) !== canonical(draft) };
}

// ───────────────────────────── writes ─────────────────────────────

/** Idempotent: creates any missing system page (empty, unpublished). Safe to call on every visit of the CMS. */
export async function ensureSystemPages(ctx: AuthContext): Promise<number> {
  need(ctx, "cms.edit");
  const existing = new Set((await prisma.cmsPage.findMany({ where: { slug: { in: SYSTEM_PAGES.map((p) => p.slug) } }, select: { slug: true } })).map((p) => p.slug));
  const missing = SYSTEM_PAGES.filter((p) => !existing.has(p.slug));
  if (missing.length === 0) return 0;
  return prisma.$transaction(async (tx) => {
    const r = await tx.cmsPage.createMany({ data: missing.map((p) => ({ slug: p.slug, title: p.title, isSystem: true, createdById: ctx.userId })), skipDuplicates: true });
    if (r.count) await audit(tx, actorOf(ctx), { action: "cms.page.create_system", entityType: "CmsPage", after: { slugs: missing.map((p) => p.slug) } });
    return r.count;
  });
}

export async function updatePageMeta(ctx: AuthContext, input: UpdatePageMetaInput) {
  need(ctx, "cms.edit");
  await write(async (tx) => {
    const page = await lockPage(tx, input.id, input.version);
    await tx.cmsPage.update({ where: { id: page.id }, data: { title: input.title, description: input.description || null, version: { increment: 1 } } });
    await audit(tx, actorOf(ctx), { action: "cms.page.update", entityType: "CmsPage", entityId: page.id, before: { title: page.title }, after: { title: input.title } });
  });
}

export async function addSection(ctx: AuthContext, input: AddSectionInput): Promise<{ id: string }> {
  need(ctx, "cms.edit");
  const content = validContent(input.type, input.content);
  return write(async (tx) => {
    const page = await lockPage(tx, input.pageId, input.version);
    const existing = await tx.cmsSection.findMany({ where: { pageId: page.id }, select: { sortOrder: true } });
    if (existing.length >= MAX_SECTIONS) throw new ValidationError(`A page can have at most ${MAX_SECTIONS} sections.`);
    const s = await tx.cmsSection.create({ data: { pageId: page.id, type: input.type, sortOrder: nextSortOrder(existing), content: content as Prisma.InputJsonValue }, select: { id: true } });
    await touch(tx, page.id);
    await audit(tx, actorOf(ctx), { action: "cms.section.add", entityType: "CmsPage", entityId: page.id, after: { sectionId: s.id, type: input.type } });
    return s;
  });
}

export async function updateSection(ctx: AuthContext, input: UpdateSectionInput) {
  need(ctx, "cms.edit");
  await write(async (tx) => {
    const page = await lockPage(tx, input.pageId, input.version);
    const s = await tx.cmsSection.findFirst({ where: { id: input.sectionId, pageId: page.id }, select: { id: true, type: true, isVisible: true } });
    if (!s) throw new NotFoundError("Section not found.");
    const content = validContent(s.type, input.content);
    await tx.cmsSection.update({ where: { id: s.id }, data: { content: content as Prisma.InputJsonValue, isVisible: input.isVisible } });
    await touch(tx, page.id);
    await audit(tx, actorOf(ctx), { action: "cms.section.update", entityType: "CmsPage", entityId: page.id, after: { sectionId: s.id, type: s.type, isVisible: input.isVisible } });
  });
}

export async function deleteSection(ctx: AuthContext, input: SectionRefInput) {
  need(ctx, "cms.edit");
  await write(async (tx) => {
    const page = await lockPage(tx, input.pageId, input.version);
    const r = await tx.cmsSection.deleteMany({ where: { id: input.sectionId, pageId: page.id } });
    if (r.count !== 1) throw new NotFoundError("Section not found.");
    await touch(tx, page.id);
    await audit(tx, actorOf(ctx), { action: "cms.section.delete", entityType: "CmsPage", entityId: page.id, after: { sectionId: input.sectionId } });
  });
}

/** One transaction: the complete new order (a permutation of the page's sections). */
export async function reorderSections(ctx: AuthContext, input: ReorderSectionsInput) {
  need(ctx, "cms.edit");
  await write(async (tx) => {
    const page = await lockPage(tx, input.pageId, input.version);
    const current = await tx.cmsSection.findMany({ where: { pageId: page.id }, select: { id: true } });
    if (!isPermutation(input.ids, current.map((c) => c.id))) throw new ConflictError("The sections changed while you were reordering. Reload the page and try again.");
    for (const [i, id] of input.ids.entries()) await tx.cmsSection.update({ where: { id }, data: { sortOrder: i } });
    await touch(tx, page.id);
    await audit(tx, actorOf(ctx), { action: "cms.section.reorder", entityType: "CmsPage", entityId: page.id, after: { order: input.ids } });
  });
}

/**
 * DRAFT → live. Every visible section is validated again (a schema may have tightened since it was saved) and every
 * referenced image must be a live PUBLIC CMS image; the snapshot replaces the previous one atomically.
 */
export async function publishPage(ctx: AuthContext, input: PageRefInput): Promise<{ publishedVersion: number }> {
  need(ctx, "cms.publish");
  const r = await write(async (tx) => {
    const page = await lockPage(tx, input.id, input.version);
    const sections = await tx.cmsSection.findMany({ where: { pageId: page.id }, orderBy: [{ sortOrder: "asc" }, { id: "asc" }], select: { type: true, isVisible: true, content: true } });
    const snapshot = snapshotOf(page, sections);
    const fileIds = snapshot.sections.flatMap((s) => sectionFileIds(s.type, s.content));
    const ok = await livePublicFileIds(tx, fileIds, CMS_IMAGE_PURPOSES);
    if (fileIds.some((f) => !ok.has(f))) throw new ValidationError("An image on this page is missing or not a website image. Choose the image again, then publish.");
    const publishedVersion = page.publishedVersion + 1;
    await tx.cmsPage.update({
      where: { id: page.id },
      data: { published: snapshot as unknown as Prisma.InputJsonValue, publishedAt: new Date(), publishedById: ctx.userId, publishedVersion, version: { increment: 1 } },
    });
    await audit(tx, actorOf(ctx), { action: "cms.page.publish", entityType: "CmsPage", entityId: page.id, after: { slug: page.slug, publishedVersion, sections: snapshot.sections.length } });
    return { publishedVersion, slug: page.slug };
  });
  invalidatePublishedPage(r.slug);
  return { publishedVersion: r.publishedVersion };
}

/** Takes a non-system page off the site (the draft stays). System pages can't be unpublished — edit them instead. */
export async function unpublishPage(ctx: AuthContext, input: PageRefInput) {
  need(ctx, "cms.publish");
  const slug = await write(async (tx) => {
    const page = await lockPage(tx, input.id, input.version);
    if (page.isSystem) throw new ConflictError("This page is part of the website and can't be taken offline. Edit it instead.");
    if (!page.isPublished) throw new ConflictError("This page isn't published.");
    await tx.cmsPage.update({ where: { id: page.id }, data: { published: Prisma.DbNull, publishedAt: null, version: { increment: 1 } } });
    await audit(tx, actorOf(ctx), { action: "cms.page.unpublish", entityType: "CmsPage", entityId: page.id, after: { slug: page.slug } });
    return page.slug;
  });
  invalidatePublishedPage(slug);
}

// ───────────────────────────── helpers ─────────────────────────────

function validContent(type: string, content: unknown): unknown {
  const r = parseSectionContent(type, content);
  if (!r.success) throw new ValidationError(r.error.issues[0]?.message ?? "Check the section's fields.");
  return r.data;
}

async function lockPage(tx: Tx, id: string, version: number) {
  const [row] = await tx.$queryRaw<{ id: string; version: number }[]>`SELECT id, version FROM cms_page WHERE id = ${id} AND deleted_at IS NULL FOR UPDATE`;
  if (!row) throw new NotFoundError(NOT_FOUND);
  if (row.version !== version) throw new ConflictError("This page was changed by someone else. Reload it and try again.");
  const p = await tx.cmsPage.findUniqueOrThrow({ where: { id }, select: { id: true, slug: true, title: true, description: true, isSystem: true, publishedVersion: true, publishedAt: true } });
  return { ...p, isPublished: p.publishedAt !== null };
}

const touch = (tx: Tx, id: string) => tx.cmsPage.update({ where: { id }, data: { version: { increment: 1 } } });

/** Pure: the public snapshot of a page — visible sections only, in order. */
export function snapshotOf(page: { title: string; description: string | null }, sections: readonly { type: string; isVisible: boolean; content: unknown }[]): PublishedSnapshot {
  return {
    title: page.title,
    description: page.description,
    sections: sections.filter((s) => s.isVisible).map((s) => ({ type: s.type as SectionType, content: s.content })),
  };
}

/** Pure: key-order-independent JSON, to compare a draft with the published snapshot. */
export function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  if (v && typeof v === "object") return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`).join(",")}}`;
  return JSON.stringify(v ?? null);
}
