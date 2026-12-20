import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { integrationEnabled } from "../test-scope";
import { cleanupRun, userSteps } from "./run-cleanup";

/**
 * Phase 8C-M3 — admission enquiries against the Test database: storage + audit without personal data; the staff inbox
 * alert (enquiry.manage holders only); status moves and the closed_at CHECK; reopen; version conflicts and a race;
 * assignment only to enquiry.manage holders; the note audited without its text; table-driven RBAC over every role.
 * Synthetic rows only, marked with the run id. Cleanup (owner rule after KI-125): this run's ids only, ownership
 * proven first (run-cleanup.ts); audit_log is never touched; rate-limit counters expire on their own.
 * PENDING owner approval to run on Test.
 */
const enabled = integrationEnabled();

const load = async () => ({
  ...(await import("@/lib/db")),
  ...(await import("@/lib/auth/session")),
  ...(await import("@/lib/rbac/catalog")),
  ...(await import("@/lib/errors")),
  ...(await import("@/modules/enquiries/enquiries.public")),
  ...(await import("@/modules/enquiries/enquiries.service")),
});
const m = enabled ? await load() : (null as unknown as Awaited<ReturnType<typeof load>>);

describe.skipIf(!enabled)("admission enquiries (integration)", () => {
  const run = `enq${Date.now().toString(36)}`;
  const ctxByRole = new Map<string, NonNullable<Awaited<ReturnType<typeof m.validateSessionToken>>>>();
  const userByRole = new Map<string, string>();
  const officer = () => ctxByRole.get("ADMISSION_OFFICER")!;
  const userIds: string[] = [];
  const enquiryIds: string[] = [];

  const store = async (n: number) => {
    const id = await m.storeEnquiry({ guardianName: `${run} Guardian ${n}`, phone: "+91 90000 0000" + (n % 10), childName: `${run} Child ${n}`, classSought: "Class 1", message: "Synthetic enquiry" }, `ip-${run}`);
    enquiryIds.push(id);
    return id;
  };
  const row = (id: string) => m.prisma.admissionEnquiry.findUniqueOrThrow({ where: { id }, select: { status: true, closedAt: true, handledById: true, note: true, version: true } });
  const audits = (id: string) => m.prisma.auditLog.findMany({ where: { entityType: "AdmissionEnquiry", entityId: id }, orderBy: { id: "asc" }, select: { action: true, actorId: true, before: true, after: true } });

  beforeAll(async () => {
    await (await import("./catalog-setup")).ensureCatalog();
    for (const r of m.ROLES) {
      if (r.key === "SUPER_ADMIN") continue;
      const role = await m.prisma.role.findUniqueOrThrow({ where: { key: r.key } });
      const consent = r.key === "PARENT" || r.key === "STUDENT" ? { privacyConsentAt: new Date(), privacyConsentVersion: "1" } : {};
      const u = await m.prisma.user.create({ data: { username: `${run}-${r.key.toLowerCase()}`, displayName: `Synthetic ${r.key}`, passwordHash: "x", ...consent, roles: { create: { roleId: role.id } } } });
      userIds.push(u.id);
      userByRole.set(r.key, u.id);
      const { token } = await m.createSession(u.id, { long: false });
      const ctx = await m.validateSessionToken(token);
      if (!ctx) throw new Error(`fixture: no session for ${r.key}`);
      ctxByRole.set(r.key, ctx);
    }
  });

  afterAll(async () => {
    const { prisma } = m;
    try {
      const keys = enquiryIds.map((id) => `enquiry:${id}`);
      const notes = (await prisma.notification.findMany({ where: { dedupeKey: { in: keys } }, select: { id: true } })).map((n) => n.id);
      await cleanupRun(run, [
        // Alerts for THIS run's enquiries (keyed by their ids), whoever received them.
        { table: "notification", ids: notes, owned: (ids) => prisma.notification.count({ where: { id: { in: ids }, dedupeKey: { in: keys } } }), remove: (ids) => prisma.notification.deleteMany({ where: { id: { in: ids } } }) },
        { table: "admission_enquiry", ids: enquiryIds, owned: (ids) => prisma.admissionEnquiry.count({ where: { id: { in: ids }, guardianName: { startsWith: `${run} ` } } }), remove: (ids) => prisma.admissionEnquiry.deleteMany({ where: { id: { in: ids } } }) },
        ...(await userSteps(prisma, run, userIds)),
      ]);
    } finally {
      await prisma.$disconnect();
    }
  });

  it("stores an enquiry with an audit row that holds no personal data; managers get one inbox alert, others none", async () => {
    const id = await store(1);
    const e = await m.prisma.admissionEnquiry.findUniqueOrThrow({ where: { id }, select: { status: true, ipHash: true, closedAt: true, handledById: true } });
    expect(e).toEqual({ status: "NEW", ipHash: `ip-${run}`, closedAt: null, handledById: null });
    const [a] = await audits(id);
    expect(a).toMatchObject({ action: "enquiry.create", actorId: null, after: { classSought: "Class 1" } });
    expect(JSON.stringify(a)).not.toMatch(new RegExp(`${run} (Guardian|Child)|90000`));

    await m.notifyEnquiryManagers(id);
    const got = await m.prisma.notification.findMany({ where: { dedupeKey: `enquiry:${id}` }, select: { userId: true, link: true, title: true, body: true } });
    const officerId = userByRole.get("ADMISSION_OFFICER")!;
    expect(got.some((n) => n.userId === officerId)).toBe(true);
    for (const k of ["TEACHER", "PRINCIPAL", "PARENT", "STUDENT", "ACCOUNTANT"]) if (userByRole.has(k)) expect(got.some((n) => n.userId === userByRole.get(k)), k).toBe(false);
    for (const n of got) {
      expect(n.link).toBe(`/erp/enquiries/${id}`);
      expect(`${n.title} ${n.body}`).not.toMatch(new RegExp(`${run}|90000`));
    }
    // Delivered twice → still one row per person (dedupe key).
    await m.notifyEnquiryManagers(id);
    expect(await m.prisma.notification.count({ where: { dedupeKey: `enquiry:${id}`, userId: officerId } })).toBe(1);
    // Opening the enquiry marks the officer's alert read.
    await m.getEnquiry(officer(), id);
    expect((await m.prisma.notification.findFirstOrThrow({ where: { dedupeKey: `enquiry:${id}`, userId: officerId }, select: { readAt: true } })).readAt).not.toBeNull();
  });

  it("status: the first action takes the enquiry; closing stamps closed_at; reopen clears it; audit has statuses only", async () => {
    const id = await store(2);
    await m.setEnquiryStatus(officer(), { id, version: 1, status: "CONTACTED" });
    let r = await row(id);
    expect(r).toMatchObject({ status: "CONTACTED", closedAt: null, handledById: userByRole.get("ADMISSION_OFFICER"), version: 2 });
    await m.setEnquiryStatus(officer(), { id, version: 2, status: "CLOSED" });
    r = await row(id);
    expect(r.status).toBe("CLOSED");
    expect(r.closedAt).not.toBeNull();
    await expect(m.setEnquiryStatus(officer(), { id, version: 3, status: "NEW" })).rejects.toBeInstanceOf(m.ValidationError);
    await m.setEnquiryStatus(officer(), { id, version: 3, status: "CONTACTED" });
    r = await row(id);
    expect(r).toMatchObject({ status: "CONTACTED", closedAt: null, version: 4 });
    expect((await audits(id)).map((a) => [a.action, a.before, a.after])).toEqual([
      ["enquiry.create", null, { classSought: "Class 1" }],
      ["enquiry.status", { status: "NEW" }, { status: "CONTACTED", assigneeId: userByRole.get("ADMISSION_OFFICER") }],
      ["enquiry.status", { status: "CONTACTED" }, { status: "CLOSED" }],
      ["enquiry.status", { status: "CLOSED" }, { status: "CONTACTED" }],
    ]);
  });

  it("the database refuses CLOSED without closed_at (CHECK), whatever the caller", async () => {
    const id = await store(3);
    await expect(m.prisma.admissionEnquiry.update({ where: { id }, data: { status: "CLOSED" } })).rejects.toThrow();
    expect((await row(id)).status).toBe("NEW");
  });

  it("a stale version is refused; two managers acting at once → exactly one wins", async () => {
    const id = await store(4);
    const admin = ctxByRole.get("SCHOOL_ADMIN")!;
    const results = await Promise.allSettled([
      m.setEnquiryStatus(officer(), { id, version: 1, status: "CONTACTED" }),
      m.setEnquiryStatus(admin, { id, version: 1, status: "CLOSED" }),
    ]);
    expect(results.filter((x) => x.status === "fulfilled")).toHaveLength(1);
    const failed = results.find((x) => x.status === "rejected") as PromiseRejectedResult;
    expect(failed.reason).toBeInstanceOf(m.ConflictError);
    expect((await row(id)).version).toBe(2);
    await expect(m.saveEnquiryNote(officer(), { id, version: 1, note: "late" })).rejects.toBeInstanceOf(m.ConflictError);
  });

  it("assignment only to enquiry.manage holders; the note is saved and audited without its text", async () => {
    const id = await store(5);
    const principalId = userByRole.get("PRINCIPAL")!; // enquiry.read only
    const adminId = userByRole.get("SCHOOL_ADMIN")!; // enquiry.manage
    await expect(m.assignEnquiry(officer(), { id, version: 1, assigneeId: principalId })).rejects.toBeInstanceOf(m.ValidationError);
    expect((await m.listEnquiryAssignees(officer())).some((a) => a.id === adminId)).toBe(true);
    await m.assignEnquiry(officer(), { id, version: 1, assigneeId: adminId });
    expect((await row(id)).handledById).toBe(adminId);
    await m.saveEnquiryNote(officer(), { id, version: 2, note: `${run} called back, visit on Monday` });
    const r = await row(id);
    expect(r.note).toBe(`${run} called back, visit on Monday`);
    expect(r.handledById).toBe(adminId); // a note doesn't take an assigned enquiry
    const log = await audits(id);
    expect(log.map((a) => a.action)).toEqual(["enquiry.create", "enquiry.assign", "enquiry.note"]);
    expect(log[1]).toMatchObject({ before: { assigneeId: null }, after: { assigneeId: adminId } });
    expect(log[2]!.after).toEqual({ noteChanged: true, noteLength: `${run} called back, visit on Monday`.length });
    expect(JSON.stringify(log)).not.toContain("visit on Monday");
    await m.assignEnquiry(officer(), { id, version: 3, assigneeId: "" });
    expect((await row(id)).handledById).toBeNull();
  });

  it("RBAC over every seeded role: read needs enquiry.read; changes need enquiry.manage; portal never", async () => {
    const id = await store(6);
    for (const r of m.ROLES) {
      if (r.key === "SUPER_ADMIN") continue;
      const c = ctxByRole.get(r.key)!;
      const grants = r.grants.map(m.normalizeGrant);
      const canRead = grants.some((g) => g.key === "enquiry.read" && g.scope === "ALL");
      const canManage = canRead && grants.some((g) => g.key === "enquiry.manage" && g.scope === "ALL");
      if (canRead) expect((await m.getEnquiry(c, id)).id, r.key).toBe(id);
      else await expect(m.getEnquiry(c, id), r.key).rejects.toBeInstanceOf(m.ForbiddenError);
      if (!canManage) {
        await expect(m.setEnquiryStatus(c, { id, version: 1, status: "CONTACTED" }), r.key).rejects.toBeInstanceOf(m.ForbiddenError);
        await expect(m.saveEnquiryNote(c, { id, version: 1, note: "x" }), r.key).rejects.toBeInstanceOf(m.ForbiddenError);
      }
    }
    expect((await row(id)).version).toBe(1); // nothing changed by the refused calls
    const list = await m.listEnquiries(officer(), { status: "NEW" });
    expect(list.rows.some((x) => x.id === id)).toBe(true);
    expect(Object.keys(list.rows[0]!)).not.toContain("phone");
  });
});
