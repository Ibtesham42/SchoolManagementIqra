import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { integrationEnabled } from "../test-scope";
import { protectedCleanup, superAdminLocked } from "./run-cleanup";
import { ledgerClosureSteps } from "./run-closure";
import { prismaRunner, RunLedger } from "./run-ledger";
import { linkTeachingEmployee } from "./staff-fixture";

/**
 * Phase 7E-M2 / M3 against real Postgres (Test branch only, S-05 guard). PHASE_7_PLAN 7E acceptance:
 * - school documents: a confidential row is NotFound for `schooldoc.read` without manage (list, detail, file); the
 *   supersede chain (old → SUPERSEDED, a version superseded once, parallel renewals: one wins); remove restores the
 *   replaced version; the expiry list;
 * - events: a duty for a non-ACTIVE employee refused; the duty holder gets one in-app notice (personal `duty:` key) and
 *   sees the event (own duty only); cancelling notifies each holder once; a cancelled event can't change; Teacher can't list.
 * In-memory storage driver; the current session is set for this suite and put back in afterAll.
 */
const enabled = integrationEnabled();

const load = async () => ({
  ...(await import("@/lib/db")),
  ...(await import("@/modules/identity/super-admin-guard")),
  ...(await import("@/lib/auth/session")),
  ...(await import("@/lib/storage/driver")),
  ...(await import("@/modules/schooldocs/schooldocs.service")),
  ...(await import("@/modules/events/events.service")),
  ...(await import("@/modules/notifications/notifications.staff")),
});
const m = enabled ? await load() : (null as unknown as Awaited<ReturnType<typeof load>>);

describe.skipIf(!enabled)("School documents & internal events 7E (integration)", () => {
  const run = `sd${Date.now().toString(36)}`;
  /** Exact ids this run created (owner rule 2026-12-16): afterAll deletes only these and rows found through them. */
  let ledger: RunLedger | undefined;
  /** Records a row this run created and returns it. */
  const own = <T extends { id: string } | null | undefined>(table: string, row: T): T => {
    ledger!.record(table, row?.id);
    return row;
  };
  const Y = 2100 + Math.floor(Math.random() * 700);
  const d = (s: string) => new Date(`${s}T00:00:00.000Z`);
  type Ctx = NonNullable<Awaited<ReturnType<typeof m.validateSessionToken>>>;
  let admin: Ctx, principal: Ctx, teacher: Ctx, teacherUserId: string, teacherEmp: string, leftEmp: string, sessionId: string;
  let beforeSession: string | null | undefined = undefined; // undefined = never read
  const docIds: string[] = [];
  const PDF = (n: number) => ({ bytes: new Uint8Array(Buffer.from(`%PDF-1.7\nsynthetic ${run} ${n}\n%%EOF`)), fileName: `doc-${n}.pdf` });
  const fields = (over: Partial<Parameters<typeof m.addSchoolDocument>[1]> = {}) => ({
    category: "NOC" as const,
    label: null,
    title: `${run} Fire safety NOC`,
    referenceNo: null,
    authority: "Synthetic fire department",
    issuedOn: "2026-01-01",
    validFrom: null,
    expiresOn: "2026-12-31",
    confidential: false,
    supersedesId: null,
    ...over,
  });
  const add = async (ctx: Ctx, over: Parameters<typeof fields>[0] = {}, n = 1) => {
    const r = await m.addSchoolDocument(ctx, fields(over), PDF(n));
    docIds.push(r.id);
    return r.id;
  };
  async function user(suffix: string, roleKey: string) {
    const role = await m.prisma.role.findUniqueOrThrow({ where: { key: roleKey } });
    return own("user", await m.prisma.user.create({ data: { username: `${run}-${suffix}`, displayName: `Synthetic ${suffix}`, passwordHash: "x", roles: { create: { roleId: role.id } } } }));
  }
  const login = async (id: string) => (await m.validateSessionToken((await m.createSession(id, { long: false })).token))!;
  const ev = (over: Partial<Parameters<typeof m.createEvent>[1]> = {}) => ({
    title: `${run} Sports day`,
    kind: "SPORTS" as const,
    startsOn: `${Y}-01-10`,
    endsOn: `${Y}-01-10`,
    startTime: "09:00",
    endTime: "13:00",
    venue: "Ground",
    details: null,
    inChargeEmployeeId: null,
    ...over,
  });

  beforeAll(async () => {
    await (await import("./catalog-setup")).ensureCatalog();
    ledger = await RunLedger.begin(prismaRunner(m.prisma), run, "schooldocs-events");
    m.setStorageDriverForTests(new m.MemoryDriver());
    beforeSession = (await m.prisma.schoolSetting.findUniqueOrThrow({ where: { id: "default" }, select: { currentAcademicSessionId: true } })).currentAcademicSessionId;
    admin = await login((await user("adm", "SCHOOL_ADMIN")).id);
    principal = await login((await user("prin", "PRINCIPAL")).id);
    const t = await user("teach", "TEACHER");
    teacherUserId = t.id;
    teacherEmp = await linkTeachingEmployee(m.prisma, run, t.id, { ledger: ledger! });
    teacher = await login(t.id);
    const leaver = await user("left", "TEACHER");
    leftEmp = await linkTeachingEmployee(m.prisma, run, leaver.id, { ledger: ledger!, status: "RESIGNED" });
    sessionId = (own("academic_session", await m.prisma.academicSession.create({ data: { name: `${run}-${Y}`, startDate: d(`${Y - 1}-04-01`), endDate: d(`${Y}-03-31`), status: "ACTIVE" } }))).id;
    await m.prisma.schoolSetting.update({ where: { id: "default" }, data: { currentAcademicSessionId: sessionId } });
  }, 300_000);

  afterAll(async () => {
    const { prisma } = m;
    if (!prisma) return;
    try {
      // Restore only what beforeAll actually read: a setup that failed earlier must not write defaults over real settings (KI-118 follow-up).
      if (beforeSession !== undefined) await prisma.schoolSetting.update({ where: { id: "default" }, data: { currentAcademicSessionId: beforeSession } });
      if (!ledger) return; // beforeAll failed before anything was created
      const db = prismaRunner(prisma);
      // Exact ids only: the ledger's rows and the rows that hang off them (documents — a supersedes chain is removed leaf
      // first —, their files, events, staff fixtures). Blobs live in the in-memory driver only.
      const plan = await ledgerClosureSteps(db, ledger, { locked: superAdminLocked(prisma, m.lockSuperAdminGuard) });
      await protectedCleanup(db, ledger, plan.steps);
    } finally {
      m.setStorageDriverForTests(undefined);
      await prisma.$disconnect();
    }
  }, 300_000);

  it("confidential rows: NotFound for schooldoc.read without manage — list, detail and file", async () => {
    const open = await add(admin);
    const secret = await add(admin, { category: "LEGAL", title: `${run} Settlement deed`, confidential: true }, 2);
    const asPrincipal = await m.listSchoolDocuments(principal, { q: run, category: "", status: "ALL", page: 1 });
    expect(asPrincipal.rows.map((r) => r.id)).toContain(open);
    expect(asPrincipal.rows.map((r) => r.id)).not.toContain(secret);
    await expect(m.getSchoolDocument(principal, secret)).rejects.toMatchObject({ name: "NotFoundError" });
    await expect(m.readSchoolDocumentFile(principal, secret)).rejects.toMatchObject({ name: "NotFoundError" });
    await expect(m.readSchoolDocumentFile(principal, open)).resolves.toBeTruthy();
    expect((await m.listSchoolDocuments(admin, { q: run, category: "", status: "ALL", page: 1 })).rows.map((r) => r.id)).toContain(secret);
    await expect(m.listSchoolDocuments(teacher, { q: "", category: "", status: "CURRENT", page: 1 })).rejects.toMatchObject({ name: "ForbiddenError" });
  });

  it("supersede: old → SUPERSEDED; parallel renewals of one version → exactly one wins; remove restores the old one", async () => {
    const v1 = await add(admin, { title: `${run} Insurance`, category: "INSURANCE" }, 3);
    const renewals = await Promise.allSettled([4, 5, 6].map((n) => m.addSchoolDocument(admin, fields({ title: `${run} Insurance`, category: "INSURANCE", supersedesId: v1, expiresOn: "2027-12-31" }), PDF(n))));
    const won = renewals.filter((r) => r.status === "fulfilled");
    expect(won).toHaveLength(1);
    for (const r of renewals) if (r.status === "rejected") expect(r.reason).toMatchObject({ name: "ConflictError" });
    const v2 = (won[0] as PromiseFulfilledResult<{ id: string }>).value.id;
    expect((await m.getSchoolDocument(admin, v1)).status).toBe("SUPERSEDED");
    const doc2 = await m.getSchoolDocument(admin, v2);
    expect(doc2.history.map((h) => h.id)).toEqual([v1]);
    await expect(m.removeSchoolDocument(admin, { id: v1, version: (await m.getSchoolDocument(admin, v1)).version, reason: "Mistake" })).rejects.toMatchObject({ name: "ConflictError" });
    await m.removeSchoolDocument(admin, { id: v2, version: doc2.version, reason: "Wrong file" });
    const back = await m.getSchoolDocument(admin, v1);
    expect(back.status).toBe("CURRENT");
    // supersedes_id was cleared on the removed row, so v1 can be renewed again.
    docIds.push((await m.addSchoolDocument(admin, fields({ title: `${run} Insurance`, category: "INSURANCE", supersedesId: v1 }), PDF(7))).id);
    await expect(m.archiveSchoolDocument(admin, { id: v1, version: (await m.getSchoolDocument(admin, v1)).version })).rejects.toMatchObject({ name: "ConflictError" });
  });

  it("expiry list and the alert count include CURRENT documents due within the window", async () => {
    const due = await add(admin, { title: `${run} Building safety`, category: "SAFETY", expiresOn: "2026-01-15" }, 8);
    expect((await m.listExpiringSchoolDocuments(admin, 60)).rows.find((r) => r.id === due)).toMatchObject({ expired: true });
    expect(await m.schoolDocExpiryCountTx(m.prisma, "2026-01-31")).toBeGreaterThanOrEqual(1);
  });

  it("events: duties, notices, own view, cancel once; Teacher can't list", async () => {
    await expect(m.listEvents(teacher, { when: "upcoming", page: 1 })).rejects.toMatchObject({ name: "ForbiddenError" });
    const { id } = await m.createEvent(principal, ev());
    await expect(m.assignDuty(principal, { eventId: id, employeeId: leftEmp, duty: "Gate" })).rejects.toMatchObject({ name: "ValidationError" });
    await expect(m.assignDuty(principal, { eventId: id, employeeId: teacherEmp, duty: "Track events" })).resolves.toEqual({ changed: true });
    await expect(m.assignDuty(principal, { eventId: id, employeeId: teacherEmp, duty: "Track events" })).resolves.toEqual({ changed: false });

    const inbox = await m.listStaffNotifications(teacher);
    expect(inbox.filter((n) => n.title === `Duty: ${run} Sports day`)).toHaveLength(1);
    expect((await m.prisma.eventDuty.findFirstOrThrow({ where: { eventId: id, employeeId: teacherEmp } })).notifiedAt).not.toBeNull();

    const mine = await m.getEvent(teacher, id);
    expect(mine.duties).toEqual([expect.objectContaining({ employeeId: teacherEmp, mine: true })]);
    expect(mine.canManage).toBe(false);
    expect((await m.myDuties(teacher)).map((x) => x.eventId)).toContain(id);
    const other = await m.createEvent(principal, ev({ title: `${run} Staff meeting`, kind: "MEETING" }));
    await expect(m.getEvent(teacher, other.id)).rejects.toMatchObject({ name: "NotFoundError" });

    const v = (await m.getEvent(principal, id)).version;
    await m.cancelEvent(principal, { id, version: v, reason: "Heavy rain" });
    await expect(m.cancelEvent(principal, { id, version: v + 1, reason: "Again" })).rejects.toMatchObject({ name: "ConflictError" });
    await expect(m.assignDuty(principal, { eventId: id, employeeId: teacherEmp, duty: "Other" })).rejects.toMatchObject({ name: "ConflictError" });
    const cancelled = (await m.listStaffNotifications(teacher)).filter((n) => n.title === `Cancelled: ${run} Sports day`);
    expect(cancelled).toHaveLength(1);
    expect((await m.myDuties(teacher)).find((x) => x.eventId === id)).toMatchObject({ cancelled: true });
  }, 120_000);
});
