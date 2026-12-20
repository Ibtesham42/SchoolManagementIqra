import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { integrationEnabled } from "../test-scope";
import { cleanupRun, userSteps } from "./run-cleanup";

/**
 * Phase 8B-M2 — public notices / news / events, downloads, gallery and menus against the Test database.
 * Covers: drafts never public; scheduled and expired windows; archive hides; the file publication gate (draft files
 * never public); WebP images; menus (two levels, unsafe links refused, reorder); approvers (Principal: cms.publish,
 * no cms.edit) publish but don't edit; table-driven RBAC over every seeded role.
 * Synthetic rows only, prefixed with the run id. Cleanup removes only this run's rows and NEVER touches audit_log
 * (append-only, KI-125). In-memory storage driver: no blob leaves the process.
 */
const enabled = integrationEnabled();

const load = async () => ({
  ...(await import("@/lib/db")),
  ...(await import("@/lib/auth/session")),
  ...(await import("@/lib/rbac/catalog")),
  ...(await import("@/lib/storage/driver")),
  ...(await import("@/modules/cms/cms-posts.service")),
  ...(await import("@/modules/cms/cms-gallery.service")),
  ...(await import("@/modules/cms/cms.public")),
  ...(await import("@/lib/zoned-time")),
  ...(await import("@/modules/settings/settings.public")),
});
const m = enabled ? await load() : (null as unknown as Awaited<ReturnType<typeof load>>);

const PDF = Buffer.from("%PDF-1.7\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n");

describe.skipIf(!enabled)("CMS content (integration)", () => {
  const run = `cmsc${Date.now().toString(36)}`;
  const ctxByRole = new Map<string, NonNullable<Awaited<ReturnType<typeof m.validateSessionToken>>>>();
  const admin = () => ctxByRole.get("SCHOOL_ADMIN")!;
  const principal = () => ctxByRole.get("PRINCIPAL")!;
  const postIds: string[] = [];
  const downloadIds: string[] = [];
  const albumIds: string[] = [];
  const menuIds: string[] = [];
  const userIds: string[] = [];
  let tz = "UTC";
  /** An instant as the school-local "YYYY-MM-DDTHH:mm" the forms send (the service converts it back). */
  const local = (d: Date) => m.utcToLocalDateTime(d, tz);

  beforeAll(async () => {
    m.setStorageDriverForTests(new m.MemoryDriver());
    await (await import("./catalog-setup")).ensureCatalog();
    for (const r of m.ROLES) {
      if (r.key === "SUPER_ADMIN") continue;
      const role = await m.prisma.role.findUniqueOrThrow({ where: { key: r.key } });
      // Portal accounts (PARENT / STUDENT) are usable only after privacy consent (6A) — the other suites' fixture.
      const consent = r.key === "PARENT" || r.key === "STUDENT" ? { privacyConsentAt: new Date(), privacyConsentVersion: "1" } : {};
      const u = await m.prisma.user.create({ data: { username: `${run}-${r.key.toLowerCase()}`, displayName: `Synthetic ${r.key}`, passwordHash: "x", ...consent, roles: { create: { roleId: role.id } } } });
      userIds.push(u.id);
      const { token } = await m.createSession(u.id, { long: false });
      const ctx = await m.validateSessionToken(token);
      if (!ctx) throw new Error(`fixture: no session for ${r.key}`);
      ctxByRole.set(r.key, ctx);
    }
    tz = await m.getSchoolTimezone();
    m.clearPublicCmsCacheForTests();
  });

  afterAll(async () => {
    const { prisma } = m;
    // Exact ids only, ownership proven for every step before anything is deleted (run-cleanup.ts); audit_log is never
    // touched (KI-125); rate-limit counters expire on their own.
    try {
      const mine = { createdById: { in: userIds } };
      const menus = await prisma.cmsMenuItem.findMany({ where: { id: { in: menuIds } }, select: { id: true, parentId: true } });
      const images = (await prisma.cmsGalleryImage.findMany({ where: { albumId: { in: albumIds } }, select: { id: true } })).map((i) => i.id);
      const files = (await prisma.storedFile.findMany({ where: { uploadedById: { in: userIds } }, select: { id: true } })).map((f) => f.id);
      const menuOwned = (ids: string[]) => prisma.cmsMenuItem.count({ where: { id: { in: ids }, label: { startsWith: run } } });
      const menuRemove = (ids: string[]) => prisma.cmsMenuItem.deleteMany({ where: { id: { in: ids } } });
      await cleanupRun(run, [
        { table: "cms_menu_item (children)", ids: menus.filter((x) => x.parentId).map((x) => x.id), owned: menuOwned, remove: menuRemove },
        { table: "cms_menu_item", ids: menus.filter((x) => !x.parentId).map((x) => x.id), owned: menuOwned, remove: menuRemove },
        { table: "cms_gallery_image", ids: images, owned: (ids) => prisma.cmsGalleryImage.count({ where: { id: { in: ids }, album: { id: { in: albumIds }, ...mine } } }), remove: (ids) => prisma.cmsGalleryImage.deleteMany({ where: { id: { in: ids } } }) },
        { table: "cms_gallery_album", ids: albumIds, owned: (ids) => prisma.cmsGalleryAlbum.count({ where: { id: { in: ids }, ...mine } }), remove: (ids) => prisma.cmsGalleryAlbum.deleteMany({ where: { id: { in: ids } } }) },
        { table: "cms_download", ids: downloadIds, owned: (ids) => prisma.cmsDownload.count({ where: { id: { in: ids }, ...mine } }), remove: (ids) => prisma.cmsDownload.deleteMany({ where: { id: { in: ids } } }) },
        { table: "cms_post", ids: postIds, owned: (ids) => prisma.cmsPost.count({ where: { id: { in: ids }, ...mine } }), remove: (ids) => prisma.cmsPost.deleteMany({ where: { id: { in: ids } } }) },
        { table: "stored_file", ids: files, owned: (ids) => prisma.storedFile.count({ where: { id: { in: ids }, uploadedById: { in: userIds } } }), remove: (ids) => prisma.storedFile.deleteMany({ where: { id: { in: ids } } }) },
        ...(await userSteps(prisma, run, userIds)),
      ]);
    } finally {
      m.setStorageDriverForTests(undefined);
      await prisma.$disconnect();
    }
  });

  const post = async (id: string) => m.prisma.cmsPost.findUniqueOrThrow({ where: { id }, select: { version: true, status: true, slug: true } });

  it("posts: a draft is never public; an approver publishes; archive hides; slugs stay unique", async () => {
    const a = await m.createPost(admin(), { kind: "NOTICE", title: `${run} Exam dates`, body: "**Synthetic** notice", isPinned: false });
    const b = await m.createPost(admin(), { kind: "NOTICE", title: `${run} Exam dates`, body: "", isPinned: false });
    postIds.push(a.id, b.id);
    expect(b.slug).toBe(`${a.slug}-2`);
    m.clearPublicCmsCacheForTests();
    expect((await m.listPublishedPosts("NOTICE")).rows.some((r) => r.slug === a.slug)).toBe(false);
    expect(await m.getPublishedPost("NOTICE", a.slug)).toBeNull();
    // Principal holds cms.publish but not cms.edit: may publish, may not edit.
    await m.publishPost(principal(), { id: a.id, version: (await post(a.id)).version });
    expect((await m.getPublishedPost("NOTICE", a.slug))?.body).toBe("**Synthetic** notice");
    await expect(m.updatePost(principal(), { id: a.id, version: (await post(a.id)).version, title: "x", body: "", isPinned: false })).rejects.toMatchObject({ name: "ForbiddenError" });
    await m.archivePost(principal(), { id: a.id, version: (await post(a.id)).version });
    expect(await m.getPublishedPost("NOTICE", a.slug)).toBeNull();
  });

  it("posts: scheduled and expiring windows are respected", async () => {
    const soon = new Date(Date.now() + 2 * 3600_000);
    const later = new Date(Date.now() + 6 * 3600_000);
    const p = await m.createPost(admin(), { kind: "NEWS", title: `${run} Scheduled`, body: "", publishAt: local(soon), expiresAt: local(later), isPinned: false });
    postIds.push(p.id);
    const r = await m.publishPost(principal(), { id: p.id, version: (await post(p.id)).version });
    expect(r.scheduled).toBe(true);
    const row = await m.prisma.cmsPost.findUniqueOrThrow({ where: { id: p.id }, select: { publishAt: true, expiresAt: true } });
    m.clearPublicCmsCacheForTests();
    expect(await m.getPublishedPost("NEWS", p.slug)).toBeNull(); // not started
    m.clearPublicCmsCacheForTests();
    expect(await m.getPublishedPost("NEWS", p.slug, row.publishAt!.getTime() + 1000)).not.toBeNull(); // live
    m.clearPublicCmsCacheForTests();
    expect(await m.getPublishedPost("NEWS", p.slug, row.expiresAt!.getTime() + 1000)).toBeNull(); // expired
  });

  it("events need a start; upcoming list is ordered and excludes drafts", async () => {
    await expect(m.createPost(admin(), { kind: "EVENT", title: `${run} No date`, body: "", isPinned: false })).rejects.toMatchObject({ name: "ValidationError" });
    const e = await m.createPost(admin(), { kind: "EVENT", title: `${run} Sports day`, body: "", eventStartsAt: local(new Date(Date.now() + 48 * 3600_000)), eventLocation: "Ground", isPinned: false });
    postIds.push(e.id);
    m.clearPublicCmsCacheForTests();
    expect((await m.listUpcomingEvents()).some((x) => x.slug === e.slug)).toBe(false);
    await m.publishPost(principal(), { id: e.id, version: (await post(e.id)).version });
    expect((await m.listUpcomingEvents()).find((x) => x.slug === e.slug)?.eventLocation).toBe("Ground");
  });

  it("downloads: the PDF is not public while the download is a draft; published → public; deleted → gone", async () => {
    const d = await m.createDownload(admin(), { title: `${run} Prospectus` }, { bytes: PDF, fileName: "prospectus.pdf" });
    downloadIds.push(d.id);
    const row = await m.prisma.cmsDownload.findUniqueOrThrow({ where: { id: d.id }, select: { fileId: true, version: true } });
    m.clearPublicCmsCacheForTests();
    expect(await m.isPublishedCmsFile(row.fileId)).toBe(false);
    await m.publishDownload(principal(), { id: d.id, version: row.version });
    expect(await m.isPublishedCmsFile(row.fileId)).toBe(true);
    expect((await m.listPublishedDownloads()).some((x) => x.id === d.id)).toBe(true);
    // Deleting something already public needs cms.publish as well as cms.edit (School Admin has both).
    await m.deleteDownload(admin(), { id: d.id, version: row.version + 1 });
    expect(await m.isPublishedCmsFile(row.fileId)).toBe(false);
    expect((await m.prisma.storedFile.findUniqueOrThrow({ where: { id: row.fileId }, select: { deletedAt: true } })).deletedAt).not.toBeNull();
  });

  it("gallery: photos are WebP, need a description, and are public only while the album is published", async () => {
    const a = await m.createAlbum(admin(), { title: `${run} Annual day` });
    albumIds.push(a.id);
    const png = await sharp({ create: { width: 2400, height: 1200, channels: 3, background: "#228844" } }).png().toBuffer();
    let v = (await m.prisma.cmsGalleryAlbum.findUniqueOrThrow({ where: { id: a.id }, select: { version: true } })).version;
    await expect(m.addAlbumImage(admin(), { id: a.id, version: v, altText: " " }, { bytes: png, fileName: "a.png" })).rejects.toMatchObject({ name: "ValidationError" });
    await expect(m.publishAlbum(principal(), { id: a.id, version: v })).rejects.toThrow(/at least one photo/);
    await m.addAlbumImage(admin(), { id: a.id, version: v, altText: "Synthetic stage photo" }, { bytes: png, fileName: "stage.png" });
    const img = await m.prisma.cmsGalleryImage.findFirstOrThrow({ where: { albumId: a.id }, select: { fileId: true, file: { select: { mimeType: true, visibility: true, purpose: true } } } });
    expect(img.file).toEqual({ mimeType: "image/webp", visibility: "PUBLIC", purpose: "cms.image" });
    m.clearPublicCmsCacheForTests();
    expect(await m.isPublishedCmsFile(img.fileId)).toBe(false);
    v = (await m.prisma.cmsGalleryAlbum.findUniqueOrThrow({ where: { id: a.id }, select: { version: true } })).version;
    await m.publishAlbum(principal(), { id: a.id, version: v });
    expect(await m.isPublishedCmsFile(img.fileId)).toBe(true);
    expect((await m.getPublishedAlbum(a.slug))?.images).toEqual([{ fileId: img.fileId, altText: "Synthetic stage photo", caption: null }]);
    await m.archiveAlbum(principal(), { id: a.id, version: v + 1 });
    expect(await m.isPublishedCmsFile(img.fileId)).toBe(false);
  });

  it("menus: two levels, safe links only, reorder; School Admin and Principal may change them", async () => {
    await expect(m.createMenuItem(admin(), { location: "FOOTER", label: "Bad", href: "javascript:alert(1)", isVisible: true, openInNewTab: false })).rejects.toMatchObject({ name: "ValidationError" });
    const top = await m.createMenuItem(admin(), { location: "FOOTER", label: `${run} About`, href: "/about", isVisible: true, openInNewTab: false });
    const child = await m.createMenuItem(principal(), { location: "FOOTER", parentId: top.id, label: `${run} History`, href: "/about", isVisible: true, openInNewTab: false });
    menuIds.push(top.id, child.id);
    await expect(m.createMenuItem(admin(), { location: "FOOTER", parentId: child.id, label: "Too deep", href: "/x", isVisible: true, openInNewTab: false })).rejects.toThrow(/two levels/);
    const second = await m.createMenuItem(admin(), { location: "FOOTER", label: `${run} Contact`, href: "mailto:office@example.org", isVisible: true, openInNewTab: false });
    menuIds.push(second.id);
    await m.moveMenuItem(admin(), { id: second.id, direction: "up" });
    const items = await m.listMenuForEdit(admin(), "FOOTER");
    const mine = items.filter((i) => i.label.startsWith(run) && !i.parentId).map((i) => i.label);
    expect(mine.indexOf(`${run} Contact`)).toBeLessThan(mine.indexOf(`${run} About`));
    m.clearPublicCmsCacheForTests();
    const tree = await m.getMenu("FOOTER");
    expect(tree.find((t) => t.label === `${run} About`)?.children.map((c) => c.label)).toEqual([`${run} History`]);
  });

  it("RBAC over every seeded role: read cms.read; create cms.edit; publish and menus cms.publish", async () => {
    const draft = await m.createPost(admin(), { kind: "NEWS", title: `${run} RBAC`, body: "", isPinned: false });
    postIds.push(draft.id);
    for (const [key, ctx] of ctxByRole) {
      const perms = new Set(m.ROLES.find((r) => r.key === key)!.grants.map((g) => (Array.isArray(g) ? g[0] : g)));
      const expectGate = async (allowed: boolean, p: Promise<unknown>, what: string) => {
        if (allowed) await p.catch((e: { name?: string }) => expect(e.name, `${key} ${what}`).not.toBe("ForbiddenError"));
        else await expect(p, `${key} ${what}`).rejects.toMatchObject({ name: "ForbiddenError" });
      };
      await expectGate(perms.has("cms.read"), m.listPostsForEdit(ctx, { kind: "NEWS" }), "list posts");
      await expectGate(perms.has("cms.read"), m.listMenuForEdit(ctx, "HEADER"), "list menu");
      if (!perms.has("cms.edit")) {
        await expect(m.createPost(ctx, { kind: "NEWS", title: "x", body: "", isPinned: false }), key).rejects.toMatchObject({ name: "ForbiddenError" });
        await expect(m.createAlbum(ctx, { title: "x" }), key).rejects.toMatchObject({ name: "ForbiddenError" });
      }
      if (!perms.has("cms.publish")) {
        await expect(m.publishPost(ctx, { id: draft.id, version: (await post(draft.id)).version }), key).rejects.toMatchObject({ name: "ForbiddenError" });
        await expect(m.createMenuItem(ctx, { location: "HEADER", label: "x", href: "/x", isVisible: true, openInNewTab: false }), key).rejects.toMatchObject({ name: "ForbiddenError" });
      }
    }
  });
});
