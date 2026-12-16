import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { integrationEnabled } from "../test-scope";

/**
 * Phase 7F-M1 — go-live student import (O31, O32, ADR-056, ADR-059) against the Test branch. Needs NO new migration
 * (it writes existing tables only). Covers: preview writes nothing; confirm registers students + guardians + enrollments
 * with generated student IDs and verbatim admission numbers; re-upload → all skipped; the admission-number counter is
 * raised past the legacy maximum; capacity is exact against a parallel admission; a changed file is refused; RBAC; the
 * audit holds ids only; a 500-row file within 60 s. Owner decision 2026-12-15: the time-limited Super Admin window —
 * closed / expired / same-person → refused; open + another person → imported; audit names both people, the reason,
 * the times and the batch; the normal two-person approval is unchanged. NEEDS migration 20261215000300 (window table).
 * Cleanup is session-scoped.
 */
const enabled = integrationEnabled();

const load = async () => ({
  ...(await import("@/lib/db")),
  ...(await import("@/lib/auth/session")),
  ...(await import("@/lib/errors")),
  ...(await import("@/lib/csv")),
  ...(await import("@/lib/sequence")),
  ...(await import("@/modules/settings/settings.service")),
  ...(await import("@/modules/academic/classes.service")),
  ...(await import("@/modules/academic/sections.service")),
  ...(await import("@/modules/admissions/admissions.service")),
  ...(await import("@/modules/students/student-import.service")),
  ...(await import("@/modules/students/student-import.rules")),
  ...(await import("@/modules/students/students.rules")),
});
const m = enabled ? await load() : (null as unknown as Awaited<ReturnType<typeof load>>);

describe.skipIf(!enabled)("student import (integration)", () => {
  const run = `si${Date.now().toString(36)}`;
  const tag = Math.random().toString(36).slice(2, 6).toUpperCase();
  const year = 2200 + Math.floor(Math.random() * 600);
  const sessionName = `${year}-${String((year + 1) % 100).padStart(2, "0")}`;
  type Ctx = NonNullable<Awaited<ReturnType<typeof m.validateSessionToken>>>;
  let admin: Ctx, principal: Ctx, officer: Ctx, schoolAdmin: Ctx, opener: Ctx;
  let sessionId: string, classId: string, classCode: string;

  async function ctxFor(userId: string): Promise<Ctx> {
    const { token } = await m.createSession(userId, { long: false });
    return (await m.validateSessionToken(token))!;
  }
  async function user(suffix: string, roleKey: string) {
    const role = await m.prisma.role.findUniqueOrThrow({ where: { key: roleKey } });
    return m.prisma.user.create({ data: { username: `${run}-${suffix}`, displayName: `Synthetic ${suffix}`, passwordHash: "x", roles: { create: { roleId: role.id } } } });
  }
  const section = async (name: string, capacity: number) => (await m.createSectionsBulk(admin, { academicSessionId: sessionId, classId, names: [name], capacity }))[0].id;
  const ADMITTED = "2019-06-01";
  const phone = (i: number) => `97${String(10_000_000 + i).padStart(8, "0")}`;
  /** One synthetic student row (no leading + or - in any cell: lib/csv would quote it as a formula guard). */
  const rowOf = (i: number, sectionName: string, over: Record<string, string> = {}) => {
    const cells: Record<string, string> = {
      "Admission No": `LEG/${tag}/${i}`,
      "First Name": "Synthetic",
      "Last Name": `Pupil${run}${i}`.replace(/[0-9]/g, (d) => "abcdefghij"[Number(d)]!),
      "Date of Birth": "2016-05-01",
      Gender: i % 2 ? "Male" : "Female",
      Class: classCode,
      Section: sectionName,
      // A real past date (the import refuses future admissions); the far-future `year` only keeps counters unique.
      "Admission Date": ADMITTED,
      "Guardian Relation": "Mother",
      "Guardian Name": "Synthetic Parent",
      "Guardian Phone": phone(i),
      ...over,
    };
    return m.STUDENT_IMPORT_HEADER.map((h) => cells[h] ?? "");
  };
  const file = (rows: string[][]) => ({ bytes: new TextEncoder().encode(m.toCsv([...m.STUDENT_IMPORT_HEADER], rows)), fileName: "students.csv" });
  const importFile = async (ctx: Ctx, rows: string[][]) => {
    const f = file(rows);
    const p = await m.previewStudentImport(ctx, { sessionId, ...f });
    return { preview: p, result: p.canConfirm ? await m.confirmStudentImport(ctx, { sessionId, digest: p.digest, ...f }) : null };
  };

  beforeAll(async () => {
    await (await import("./catalog-setup")).ensureCatalog();
    const [root, pr, ao, sa, op] = await Promise.all([user("root", "SUPER_ADMIN"), user("pr", "PRINCIPAL"), user("ao", "ADMISSION_OFFICER"), user("sa", "SCHOOL_ADMIN"), user("op", "SUPER_ADMIN")]);
    [admin, principal, officer, schoolAdmin, opener] = await Promise.all([ctxFor(root.id), ctxFor(pr.id), ctxFor(ao.id), ctxFor(sa.id), ctxFor(op.id)]);
    await m.openImportWindow(opener, { reason: `Synthetic go-live load ${run}` });
    sessionId = (await m.createAcademicSession(admin, { name: sessionName, startDate: `${year}-04-01`, endDate: `${year + 1}-03-31` })).id;
    await m.changeAcademicSessionStatus(admin, sessionId, "ACTIVE");
    classCode = `${tag}-I`;
    classId = (await m.createClass(admin, { code: classCode, name: `${run} Class I`, numericLevel: 4, displayOrder: 0, defaultSectionCapacity: null }))!.id;
  }, 120_000);

  afterAll(async () => {
    const { prisma } = m;
    if (sessionId) {
      const students = await prisma.student.findMany({ where: { admittedSessionId: sessionId }, select: { id: true } });
      const studentIds = students.map((x) => x.id);
      const links = await prisma.studentGuardian.findMany({ where: { studentId: { in: studentIds } }, select: { guardianId: true } });
      const guardianIds = [...new Set(links.map((l) => l.guardianId))];
      await prisma.admissionApplication.deleteMany({ where: { academicSessionId: sessionId } });
      await prisma.studentEnrollment.deleteMany({ where: { academicSessionId: sessionId } });
      await prisma.studentGuardian.deleteMany({ where: { studentId: { in: studentIds } } });
      await prisma.student.deleteMany({ where: { admittedSessionId: sessionId } });
      await prisma.guardian.deleteMany({ where: { id: { in: guardianIds }, students: { none: {} }, applicantLinks: { none: {} } } });
      await prisma.sequenceCounter.deleteMany({ where: { key: { in: [`student_id:${year}`, `admission_no:${year}`, `admission_no:${year - 3}`, `application_no:${sessionName}`] } } });
      await prisma.section.deleteMany({ where: { academicSessionId: sessionId } });
      await prisma.schoolClass.deleteMany({ where: { id: classId } });
      await prisma.academicSession.deleteMany({ where: { id: sessionId } });
    }
    const runUsers = (await prisma.user.findMany({ where: { username: { startsWith: run } }, select: { id: true } })).map((u) => u.id);
    await prisma.studentImportWindow.deleteMany({ where: { OR: [{ openedById: { in: runUsers } }, { closedById: { in: runUsers } }] } });
    await prisma.user.deleteMany({ where: { username: { startsWith: run } } });
    await prisma.$disconnect();
  }, 300_000);

  const reopen = () => m.openImportWindow(opener, { reason: `Synthetic go-live load ${run}` });

  it("the time-limited window: closed / expired / opener → refused; the normal two-person approval is unchanged", async () => {
    await section("W", 10);
    const f = file([rowOf(5, "W")]);
    const w = await reopen();
    // The Super Admin who opened it can't import (even holding every permission).
    const p1 = await m.previewStudentImport(opener, { sessionId, ...f });
    expect(p1.windowProblem).toMatch(/another person/);
    await expect(m.confirmStudentImport(opener, { sessionId, digest: p1.digest, ...f })).rejects.toBeInstanceOf(m.ForbiddenError);
    // Closed early → refused.
    await m.closeImportWindow(opener, { id: w.id });
    await expect(m.closeImportWindow(opener, { id: w.id })).rejects.toBeInstanceOf(m.ConflictError);
    const p2 = await m.previewStudentImport(schoolAdmin, { sessionId, ...f });
    expect([p2.canConfirm, p2.windowProblem]).toEqual([false, expect.stringMatching(/closed/)]);
    await expect(m.confirmStudentImport(schoolAdmin, { sessionId, digest: p2.digest, ...f })).rejects.toBeInstanceOf(m.ForbiddenError);
    // Expired (moved 40 minutes into the past; the 30-minute CHECK still holds) → refused.
    const w2 = await reopen();
    await m.prisma.$executeRaw`UPDATE student_import_window SET opened_at = now() - interval '40 minutes', expires_at = now() - interval '10 minutes' WHERE id = ${w2.id}`;
    await expect(m.confirmStudentImport(schoolAdmin, { sessionId, digest: p2.digest, ...f })).rejects.toBeInstanceOf(m.ForbiddenError);
    // A School Admin (an importer) can't open or close a window.
    await expect(m.openImportWindow(schoolAdmin, { reason: "Trying to open it myself" })).rejects.toBeInstanceOf(m.ForbiddenError);
    await expect(m.closeImportWindow(schoolAdmin, { id: w2.id })).rejects.toBeInstanceOf(m.ForbiddenError);
    // A window whose opener is no longer active counts as closed.
    await reopen();
    await m.prisma.user.update({ where: { id: opener.userId }, data: { isActive: false } });
    try {
      expect((await m.previewStudentImport(schoolAdmin, { sessionId, ...f })).windowProblem).toMatch(/closed/);
      await expect(m.confirmStudentImport(schoolAdmin, { sessionId, digest: p2.digest, ...f })).rejects.toBeInstanceOf(m.ForbiddenError);
    } finally {
      await m.prisma.user.update({ where: { id: opener.userId }, data: { isActive: true } });
    }
    // Nothing from this file was written.
    expect(await m.prisma.student.count({ where: { admissionNo: `LEG/${tag}/5` } })).toBe(0);
    // A window longer than 30 minutes is impossible (database CHECK).
    await expect(m.prisma.$executeRaw`UPDATE student_import_window SET expires_at = opened_at + interval '31 minutes' WHERE id = ${w2.id}`).rejects.toThrow();
    // The normal path is untouched: an approver can't approve an application they created (S-14).
    const { id } = await m.createDraft(schoolAdmin, { academicSessionId: sessionId, classId, firstName: "Synthetic", middleName: null, lastName: `Selfapprove${tag}`, dob: "2016-03-03", gender: "FEMALE" });
    const v = async () => (await m.prisma.admissionApplication.findUniqueOrThrow({ where: { id }, select: { version: true } })).version;
    await m.updateGuardiansStep(schoolAdmin, { id, version: await v(), guardians: [{ relation: "MOTHER", name: "Synthetic Parent", phone: phone(98), altPhone: null, email: null, occupation: null, isPrimary: true, isEmergencyContact: true }] });
    await m.updateContactStep(schoolAdmin, { id, version: await v(), phone: null, email: null, address: { line1: "1 Example Road", line2: null, city: "Sampletown", district: null, state: "Example State", pinCode: "110001", country: "India" } });
    await m.submitApplication(schoolAdmin, id, await v());
    await m.setSection(schoolAdmin, id, await v(), (await m.prisma.section.findFirstOrThrow({ where: { academicSessionId: sessionId, name: "W" }, select: { id: true } })).id);
    await expect(m.approveApplication(schoolAdmin, { id, version: await v(), admissionDate: `${year}-06-15`, duplicateOverride: null, guardianLinks: {} })).rejects.toThrow();
    await reopen(); // the following tests import inside an open window
  });

  it("the audit records the window, both people, the reason, the times and the batch", async () => {
    await section("X", 10);
    const w = await reopen();
    const { result } = await importFile(schoolAdmin, [rowOf(6, "X")]);
    expect(result!.students).toBe(1);
    const [entry] = await m.prisma.auditLog.findMany({ where: { action: "student.import", entityId: sessionId, actorId: schoolAdmin.userId }, orderBy: { id: "desc" }, take: 1, select: { after: true } });
    const after = entry!.after as Record<string, unknown>;
    expect(after).toMatchObject({ windowId: w.id, windowOpenedById: opener.userId, importedById: schoolAdmin.userId, windowReason: `Synthetic go-live load ${run}`, windowExpiresAt: w.expiresAt.toISOString() });
    expect(typeof after.batchId).toBe("string");
    const student = await m.prisma.student.findUniqueOrThrow({ where: { admissionNo: `LEG/${tag}/6` }, select: { id: true } });
    const created = await m.prisma.auditLog.findFirstOrThrow({ where: { action: "student.create", entityId: student.id }, select: { after: true } });
    expect((created.after as Record<string, unknown>).importBatchId).toBe(after.batchId);
    const opened = await m.prisma.auditLog.findFirstOrThrow({ where: { action: "student.import_window.open", entityId: w.id }, select: { actorId: true, after: true } });
    expect([opened.actorId, (opened.after as Record<string, unknown>).reason]).toEqual([opener.userId, `Synthetic go-live load ${run}`]);
  });

  it("only Super Admin / School Admin may import (Principal and Admission Officer refused)", async () => {
    const sec = await section("R", 5);
    void sec;
    for (const c of [principal, officer]) await expect(m.previewStudentImport(c, { sessionId, ...file([rowOf(1, "R")]) })).rejects.toBeInstanceOf(m.ForbiddenError);
  });

  it("preview writes nothing; confirm imports; re-upload skips everything; audit has ids only", async () => {
    await section("A", 40);
    const rows = [rowOf(10, "A"), rowOf(11, "A", { "Guardian Phone": phone(10) /* sibling: same parent */ })];
    const f = file(rows);
    const before = await m.prisma.student.count({ where: { admittedSessionId: sessionId } });
    const p = await m.previewStudentImport(schoolAdmin, { sessionId, ...f });
    expect(p.plan.problems, JSON.stringify(p.plan.problems)).toEqual([]);
    expect(p.plan.counts).toMatchObject({ students: 2, newGuardians: 1, matchingExisting: 0 });
    expect(await m.prisma.student.count({ where: { admittedSessionId: sessionId } })).toBe(before);

    const r = await m.confirmStudentImport(schoolAdmin, { sessionId, digest: p.digest, ...f });
    expect(r.students).toBe(2);
    const made = await m.prisma.student.findMany({ where: { admissionNo: { in: [`LEG/${tag}/10`, `LEG/${tag}/11`] } }, include: { guardians: true, enrollments: true } });
    expect(made).toHaveLength(2);
    for (const s of made) {
      expect(s.studentCode).toMatch(new RegExp(`-${year}-\\d{4,}$`));
      expect([s.status, s.enrollments.length, s.enrollments[0]!.enrolledOn.toISOString().slice(0, 10), s.admissionDate.toISOString().slice(0, 10)]).toEqual(["ACTIVE", 1, `${year}-04-01`, ADMITTED]);
    }
    expect(new Set(made.flatMap((s) => s.guardians.map((g) => g.guardianId))).size).toBe(1);
    const logs = await m.prisma.auditLog.findMany({ where: { OR: [{ entityId: { in: made.map((s) => s.id) } }, { action: "student.import", entityId: sessionId }] }, select: { action: true, after: true } });
    expect(logs.map((l) => l.action)).toEqual(expect.arrayContaining(["student.create", "student.import"]));
    const text = JSON.stringify(logs);
    for (const pii of ["Synthetic Parent", "Pupil", "2016-05-01", phone(10)]) expect(text).not.toContain(pii);

    const again = await m.previewStudentImport(schoolAdmin, { sessionId, ...f });
    expect(again.plan.counts).toMatchObject({ students: 0, skipped: 2 });
    expect(again.canConfirm).toBe(false);
  });

  it("a different file than the one checked is refused", async () => {
    await section("C", 40);
    const p = await m.previewStudentImport(schoolAdmin, { sessionId, ...file([rowOf(20, "C")]) });
    await expect(m.confirmStudentImport(schoolAdmin, { sessionId, digest: p.digest, ...file([rowOf(21, "C")]) })).rejects.toBeInstanceOf(m.ConflictError);
    expect(await m.prisma.student.count({ where: { admissionNo: { in: [`LEG/${tag}/20`, `LEG/${tag}/21`] } } })).toBe(0);
  });

  it("raises the admission-number counter past a legacy number the current format could produce (O32)", async () => {
    await section("D", 40);
    const settings = await m.readAdmissionSettings(m.prisma);
    const format = settings.formats.admissionNo ?? m.DEFAULT_ADMISSION_NO_FORMAT;
    const legacy = m.formatSequence(format, 9000, { code: settings.shortCode, year: year - 3, session: sessionName, className: classCode });
    await importFile(schoolAdmin, [rowOf(30, "D", { "Admission No": legacy })]);
    const got = m.legacySequenceOf(legacy.toUpperCase(), format, settings.shortCode)!;
    const key = m.sequenceKey(m.ADMISSION_NO_SEQUENCE, format, got.tokens);
    expect((await m.prisma.sequenceCounter.findUniqueOrThrow({ where: { key } })).value).toBeGreaterThanOrEqual(9000);
  });

  it("capacity is exact against a parallel admission into the same section", async () => {
    const sec = await section("E", 3);
    // An application ready for approval into E (2 seats will be taken by the import, 1 left).
    const { id } = await m.createDraft(officer, { academicSessionId: sessionId, classId, firstName: "Synthetic", middleName: null, lastName: `Parallel${tag}`, dob: "2016-02-02", gender: "MALE" });
    const v = async () => (await m.prisma.admissionApplication.findUniqueOrThrow({ where: { id }, select: { version: true } })).version;
    await m.updateGuardiansStep(officer, { id, version: await v(), guardians: [{ relation: "MOTHER", name: "Synthetic Parent", phone: phone(99), altPhone: null, email: null, occupation: null, isPrimary: true, isEmergencyContact: true }] });
    await m.updateContactStep(officer, { id, version: await v(), phone: null, email: null, address: { line1: "1 Example Road", line2: null, city: "Sampletown", district: null, state: "Example State", pinCode: "110001", country: "India" } });
    await m.submitApplication(officer, id, await v());
    await m.setSection(principal, id, await v(), sec);
    const rows = [rowOf(40, "E"), rowOf(41, "E"), rowOf(42, "E")]; // 3 rows into a 3-seat section
    const f = file(rows);
    const p = await m.previewStudentImport(schoolAdmin, { sessionId, ...f });
    expect(p.canConfirm).toBe(true);
    const results = await Promise.allSettled([
      m.confirmStudentImport(schoolAdmin, { sessionId, digest: p.digest, ...f }),
      (async () => m.approveApplication(principal, { id, version: await v(), admissionDate: `${year}-06-15`, duplicateOverride: null, guardianLinks: {} }))(),
    ]);
    expect(results.some((r) => r.status === "fulfilled")).toBe(true);
    expect(await m.prisma.studentEnrollment.count({ where: { sectionId: sec, status: "ACTIVE" } })).toBeLessThanOrEqual(3);
  });

  it("imports 500 rows in one transaction within 60 s", async () => {
    // Sections hold at most 200 (CAPACITY_MAX): 500 rows over three sections.
    for (const n of ["F1", "F2", "F3"]) await section(n, 200);
    const rows = Array.from({ length: 500 }, (_, i) => rowOf(1000 + i, `F${Math.floor(i / 200) + 1}`));
    const started = Date.now();
    const { preview, result } = await importFile(schoolAdmin, rows);
    expect(preview.plan.problems, JSON.stringify(preview.plan.problems)).toEqual([]);
    expect(result!.students).toBe(500);
    expect(Date.now() - started).toBeLessThan(60_000);
  }, 180_000);
});
