import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { integrationEnabled } from "../test-scope";

/**
 * Phase 7F-M2 — go-live staff import against the Test branch. Needs NO new migration (existing tables only). Covers:
 * preview writes nothing; confirm creates employees + JOINED events with legacy codes verbatim and generated codes for
 * blanks; re-upload → all skipped; the employee-code counter is raised past a legacy number of the current format; a
 * changed file is refused; RBAC; audit redacts personal values. Cleanup is run-scoped (synthetic names carry the run tag).
 */
const enabled = integrationEnabled();
const load = async () => ({
  ...(await import("@/lib/db")),
  ...(await import("@/lib/auth/session")),
  ...(await import("@/lib/errors")),
  ...(await import("@/lib/csv")),
  ...(await import("@/lib/sequence")),
  ...(await import("@/modules/settings/settings.service")),
  ...(await import("@/modules/hr/master-data.service")),
  ...(await import("@/modules/hr/hr.rules")),
  ...(await import("@/modules/hr/employee-import.service")),
  ...(await import("@/modules/hr/employee-import.rules")),
});
const m = enabled ? await load() : (null as unknown as Awaited<ReturnType<typeof load>>);

describe.skipIf(!enabled)("staff import (integration)", () => {
  const run = `ei${Date.now().toString(36)}`;
  const tag = Math.random().toString(36).slice(2, 6).toUpperCase();
  const letters = (s: string) => s.replace(/[0-9]/g, (d) => "abcdefghij"[Number(d)]!);
  const surname = `Synth${letters(run)}`;
  const year = 1950 + Math.floor(Math.random() * 40); // a joining year no real counter uses
  type Ctx = NonNullable<Awaited<ReturnType<typeof m.validateSessionToken>>>;
  let admin: Ctx, hr: Ctx, teacher: Ctx;
  let deptCode: string, desigCode: string;
  const keys = new Set<string>();

  async function ctxFor(userId: string): Promise<Ctx> {
    const { token } = await m.createSession(userId, { long: false });
    return (await m.validateSessionToken(token))!;
  }
  async function user(suffix: string, roleKey: string) {
    const role = await m.prisma.role.findUniqueOrThrow({ where: { key: roleKey } });
    return m.prisma.user.create({ data: { username: `${run}-${suffix}`, displayName: `Synthetic ${suffix}`, passwordHash: "x", roles: { create: { roleId: role.id } } } });
  }
  const rowOf = (i: number, over: Record<string, string> = {}) => {
    const cells: Record<string, string> = {
      "Employee Code": `${tag}/${i}`,
      "First Name": `Staff${letters(String(i))}`,
      "Last Name": surname,
      "Date of Birth": "1940-02-02",
      Gender: "Male",
      Department: deptCode,
      Designation: desigCode,
      "Appointment Type": "Permanent",
      "Joining Date": `${year}-06-01`,
      "Personal Phone": `96${String(10_000_000 + i).padStart(8, "0")}`,
      ...over,
    };
    return m.EMPLOYEE_IMPORT_HEADER.map((h) => cells[h] ?? "");
  };
  const file = (rows: string[][]) => ({ bytes: new TextEncoder().encode(m.toCsv([...m.EMPLOYEE_IMPORT_HEADER], rows)), fileName: "staff.csv" });

  beforeAll(async () => {
    await (await import("./catalog-setup")).ensureCatalog();
    const [root, h, t] = await Promise.all([user("root", "SUPER_ADMIN"), user("hr", "HR_MANAGER"), user("t", "TEACHER")]);
    [admin, hr, teacher] = await Promise.all([ctxFor(root.id), ctxFor(h.id), ctxFor(t.id)]);
    deptCode = `D${tag}`;
    desigCode = `G${tag}`;
    await m.createDepartment(admin, { code: deptCode, name: `Synthetic dept ${run}` });
    await m.createDesignation(admin, { code: desigCode, name: `Synthetic desig ${run}`, staffType: "NON_TEACHING" });
    const settings = await m.readEmployeeSettings(m.prisma);
    const format = settings.employeeCodeFormat ?? m.DEFAULT_EMPLOYEE_CODE_FORMAT;
    keys.add(m.sequenceKey(m.EMPLOYEE_CODE_SEQUENCE, format, { code: settings.shortCode ?? undefined, year }));
  }, 120_000);

  afterAll(async () => {
    const { prisma } = m;
    const staff = await prisma.employee.findMany({ where: { lastName: surname }, select: { id: true } });
    const ids = staff.map((s) => s.id);
    await prisma.employeeServiceEvent.deleteMany({ where: { employeeId: { in: ids } } });
    await prisma.employee.deleteMany({ where: { id: { in: ids } } });
    await prisma.department.deleteMany({ where: { code: deptCode } });
    await prisma.designation.deleteMany({ where: { code: desigCode } });
    await prisma.sequenceCounter.deleteMany({ where: { key: { in: [...keys] } } });
    await prisma.user.deleteMany({ where: { username: { startsWith: run } } });
    await prisma.$disconnect();
  }, 120_000);

  it("a Teacher is refused", async () => {
    await expect(m.previewEmployeeImport(teacher, file([rowOf(1)]))).rejects.toBeInstanceOf(m.ForbiddenError);
  });

  it("preview writes nothing; confirm imports legacy and generated codes with JOINED events; re-upload skips", async () => {
    const rows = [rowOf(1), rowOf(2, { "Employee Code": "" })];
    const f = file(rows);
    const p = await m.previewEmployeeImport(hr, f);
    expect(p.plan.problems).toEqual([]);
    expect(await m.prisma.employee.count({ where: { lastName: surname } })).toBe(0);
    const r = await m.confirmEmployeeImport(hr, { digest: p.digest, ...f });
    expect(r).toMatchObject({ employees: 2, legacyCodes: 1, generatedCodes: 1 });
    const made = await m.prisma.employee.findMany({ where: { lastName: surname }, include: { serviceEvents: true } });
    expect(made.map((e) => e.employeeCode)).toContain(`${tag}/1`);
    for (const e of made) expect([e.employmentStatus, e.staffType, e.serviceEvents.map((s) => s.eventType)]).toEqual(["ACTIVE", "NON_TEACHING", ["JOINED"]]);
    const logs = await m.prisma.auditLog.findMany({ where: { entityId: { in: made.map((e) => e.id) } }, select: { after: true } });
    const text = JSON.stringify(logs);
    for (const pii of [surname, "1940-02-02", "9610000001"]) expect(text).not.toContain(pii);
    const again = await m.previewEmployeeImport(hr, f);
    expect(again.plan.counts).toMatchObject({ employees: 0, skipped: 2 });
  });

  it("raises the employee-code counter past a legacy code of the current format; a changed file is refused", async () => {
    const settings = await m.readEmployeeSettings(m.prisma);
    const format = settings.employeeCodeFormat ?? m.DEFAULT_EMPLOYEE_CODE_FORMAT;
    const legacy = m.formatSequence(format, 7000, { code: settings.shortCode ?? undefined, year });
    const f = file([rowOf(3, { "Employee Code": legacy })]);
    const p = await m.previewEmployeeImport(hr, f);
    await expect(m.confirmEmployeeImport(hr, { digest: p.digest, ...file([rowOf(4)]) })).rejects.toBeInstanceOf(m.ConflictError);
    await m.confirmEmployeeImport(hr, { digest: p.digest, ...f });
    const key = m.sequenceKey(m.EMPLOYEE_CODE_SEQUENCE, format, { code: settings.shortCode ?? undefined, year });
    expect((await m.prisma.sequenceCounter.findUniqueOrThrow({ where: { key } })).value).toBeGreaterThanOrEqual(7000);
  });
});
