import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { integrationEnabled } from "../test-scope";
import { cleanupRun, userSteps } from "./run-cleanup";

/**
 * Phase 8B-M1 — CMS pages against the Test database. PENDING until migration 20261216000000_phase8_cms is approved
 * and applied to Test (PHASE_8_MIGRATION_REVIEW.md); do not run before that.
 * Covers: draft never public, publish snapshot unaffected by later edits, hidden sections stay private, reorder in one
 * transaction, version conflicts, PUBLIC-image check at publish, audit, table-driven RBAC over every seeded role.
 * Synthetic pages only (slugs prefixed with the run id); system pages are never modified.
 */
const enabled = integrationEnabled();

const load = async () => ({
  ...(await import("@/lib/db")),
  ...(await import("@/lib/auth/session")),
  ...(await import("@/lib/rbac/catalog")),
  ...(await import("@/modules/cms/cms.service")),
  ...(await import("@/modules/cms/cms.public")),
});
const m = enabled ? await load() : (null as unknown as Awaited<ReturnType<typeof load>>);

describe.skipIf(!enabled)("CMS pages (integration)", () => {
  const run = `cmsp${Date.now().toString(36)}`;
  const ctxByRole = new Map<string, NonNullable<Awaited<ReturnType<typeof m.validateSessionToken>>>>();
  let pageId = "";
  const userIds: string[] = [];
  const slug = `${run}-page`;

  const admin = () => ctxByRole.get("SCHOOL_ADMIN")!;
  const principal = () => ctxByRole.get("PRINCIPAL")!;
  const version = async () => (await m.prisma.cmsPage.findUniqueOrThrow({ where: { id: pageId }, select: { version: true } })).version;

  beforeAll(async () => {
    await (await import("./catalog-setup")).ensureCatalog();
    for (const r of m.ROLES) {
      if (r.key === "SUPER_ADMIN") continue; // never created by tests (ADR-025)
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
    pageId = (await m.prisma.cmsPage.create({ data: { slug, title: "Synthetic page" }, select: { id: true } })).id;
    m.clearPublicCmsCacheForTests();
  });

  afterAll(async () => {
    const { prisma } = m;
    // Exact ids only, ownership proven first (run-cleanup.ts); audit_log is never touched (KI-125).
    try {
      const sections = pageId ? (await prisma.cmsSection.findMany({ where: { pageId }, select: { id: true } })).map((s) => s.id) : [];
      await cleanupRun(run, [
        { table: "cms_section", ids: sections, owned: (ids) => prisma.cmsSection.count({ where: { id: { in: ids }, pageId } }), remove: (ids) => prisma.cmsSection.deleteMany({ where: { id: { in: ids } } }) },
        { table: "cms_page", ids: pageId ? [pageId] : [], owned: (ids) => prisma.cmsPage.count({ where: { id: { in: ids }, slug } }), remove: (ids) => prisma.cmsPage.deleteMany({ where: { id: { in: ids } } }) },
        ...(await userSteps(prisma, run, userIds)),
      ]);
    } finally {
      await prisma.$disconnect();
    }
  });

  it("a draft page is never public; publishing makes the snapshot public", async () => {
    await m.addSection(admin(), { pageId, version: await version(), type: "hero", content: { heading: "Synthetic welcome" } });
    expect(await m.getPublishedPage(slug)).toBeNull();
    await expect(m.publishPage(admin(), { id: pageId, version: 1 })).rejects.toMatchObject({ name: "ConflictError" }); // stale version
    const r = await m.publishPage(principal(), { id: pageId, version: await version() });
    expect(r.publishedVersion).toBe(1);
    const pub = await m.getPublishedPage(slug);
    expect(pub?.sections).toEqual([{ type: "hero", content: { heading: "Synthetic welcome" } }]);
    expect(await m.prisma.auditLog.count({ where: { action: "cms.page.publish", entityId: pageId } })).toBe(1);
  });

  it("later draft edits and hidden sections don't reach the public page until the next publish", async () => {
    const page = await m.getPageForEdit(admin(), pageId);
    await m.updateSection(admin(), { pageId, version: page.version, sectionId: page.sections[0]!.id, content: { heading: "Changed draft" }, isVisible: true });
    await m.addSection(admin(), { pageId, version: await version(), type: "rich_text", content: { body: "Hidden draft text" } });
    const hidden = (await m.getPageForEdit(admin(), pageId)).sections[1]!;
    await m.updateSection(admin(), { pageId, version: await version(), sectionId: hidden.id, content: { body: "Hidden draft text" }, isVisible: false });
    m.clearPublicCmsCacheForTests();
    expect((await m.getPublishedPage(slug))?.sections).toEqual([{ type: "hero", content: { heading: "Synthetic welcome" } }]);
    expect((await m.getPageForEdit(admin(), pageId)).hasUnpublishedChanges).toBe(true);
    await m.publishPage(principal(), { id: pageId, version: await version() });
    const pub = await m.getPublishedPage(slug);
    expect(pub?.sections).toEqual([{ type: "hero", content: { heading: "Changed draft" } }]);
    expect(JSON.stringify(pub)).not.toContain("Hidden draft text");
  });

  it("reorder: a full permutation in one transaction; a stale or partial order is refused", async () => {
    const page = await m.getPageForEdit(admin(), pageId);
    const ids = page.sections.map((s) => s.id);
    await expect(m.reorderSections(admin(), { pageId, version: page.version, ids: [ids[0]!] })).rejects.toMatchObject({ name: "ConflictError" });
    await m.reorderSections(admin(), { pageId, version: page.version, ids: [...ids].reverse() });
    expect((await m.getPageForEdit(admin(), pageId)).sections.map((s) => s.id)).toEqual([...ids].reverse());
  });

  it("invalid content and non-public images are refused", async () => {
    await expect(m.addSection(admin(), { pageId, version: await version(), type: "hero", content: { heading: "x", cta: { label: "Go", href: "javascript:alert(1)" } } })).rejects.toMatchObject({ name: "ValidationError" });
    await m.addSection(admin(), { pageId, version: await version(), type: "hero", content: { heading: "Img", imageFileId: "no-such-file", imageAlt: "Campus" } });
    await expect(m.publishPage(principal(), { id: pageId, version: await version() })).rejects.toThrow(/not a website image/);
  });

  it("RBAC over every seeded role: read needs cms.read, edit needs cms.edit, publish needs cms.publish", async () => {
    for (const [key, ctx] of ctxByRole) {
      const perms = new Set(m.ROLES.find((r) => r.key === key)!.grants.map((g) => (Array.isArray(g) ? g[0] : g)));
      const read = m.listPages(ctx);
      if (perms.has("cms.read")) await expect(read).resolves.toBeInstanceOf(Array);
      else await expect(read, key).rejects.toMatchObject({ name: "ForbiddenError" });
      if (!perms.has("cms.edit")) await expect(m.addSection(ctx, { pageId, version: await version(), type: "rich_text", content: { body: "x" } }), key).rejects.toMatchObject({ name: "ForbiddenError" });
      if (!perms.has("cms.publish")) await expect(m.publishPage(ctx, { id: pageId, version: await version() }), key).rejects.toMatchObject({ name: "ForbiddenError" });
    }
  });
});
