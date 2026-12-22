import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { integrationEnabled } from "../test-scope";
import { clearColumnStep, discoverIds, idStep, ledgerUserSteps, protectedCleanup } from "./run-cleanup";
import { prismaRunner, RunLedger } from "./run-ledger";

/**
 * Phase 3A M2 — HR core against real Postgres (Neon Test branch only, behind the S-05 target guard; skipped
 * without TEST_DATABASE_URL). Real transactions, sequences, unique indexes, CHECKs, row locks, audit rows and
 * RBAC (PHASE_3_PLAN.md §10). Synthetic data only; everything created here is removed in afterAll except
 * audit rows (append-only by convention) and the shared employee-code counter rows.
 *
 * Needs the M2 catalog on Test (84 / 13 / 279). School Admin `employee.manage` is a new grant on an existing
 * role, which the seed core never adds by itself — ensureCatalog fails until the owner-approved grant exists.
 */
const enabled = integrationEnabled();

const load = async () => ({
  ...(await import("@/lib/db")),
  ...(await import("@/lib/auth/session")),
  ...(await import("@/lib/errors")),
  ...(await import("@/modules/hr/master-data.service")),
  ...(await import("@/modules/hr/employees.service")),
  ...(await import("@/modules/hr/hr.rules")),
  ...(await import("@/modules/hr/hr.schemas")),
  ...(await import("@/modules/settings/settings.service")),
});
const m = enabled ? await load() : (null as unknown as Awaited<ReturnType<typeof load>>);

describe.skipIf(!enabled)("HR core (integration)", () => {
  const run = `hr${Date.now().toString(36)}`;
  const tag = Math.random().toString(36).slice(2, 6).toUpperCase();
  type Ctx = NonNullable<Awaited<ReturnType<typeof m.validateSessionToken>>>;
  let hr: Ctx, schoolAdmin: Ctx, librarian: Ctx, principal: Ctx, accountant: Ctx, teacher: Ctx;
  let deptId: string, inactiveDeptId: string, teachingDesigId: string, officeDesigId: string;
  const employeeIds: string[] = [];
  /** Exact ids this run created (owner rule 2026-12-16): afterAll deletes only these. */
  let ledger: RunLedger | undefined;
  /** The sequence part of an employee code: its trailing digits, whatever the configured format. */
  const seqOf = (code: string) => Number(/(\d+)$/.exec(code)?.[1] ?? Number.NaN);
  const startedAt = new Date();

  async function ctxFor(userId: string): Promise<Ctx> {
    const { token } = await m.createSession(userId, { long: false });
    return (await m.validateSessionToken(token))!;
  }
  async function user(suffix: string, roleKey: string) {
    const role = await m.prisma.role.findUniqueOrThrow({ where: { key: roleKey } });
    const u = await m.prisma.user.create({ data: { username: `${run}-${suffix}`, displayName: `Synthetic ${suffix}`, passwordHash: "x", roles: { create: { roleId: role.id } } } });
    ledger!.record("user", u.id);
    return u;
  }
  /** Records a department / designation this run created and returns its id. */
  const recordOwn = (table: "department" | "designation", row: { id: string } | null | undefined) => {
    ledger!.record(table, row?.id);
    return row!.id;
  };
  const base = (over: Record<string, unknown> = {}) => ({
    firstName: "Synthetic",
    middleName: null,
    lastName: `Staff ${run}`,
    dob: "1985-04-10",
    gender: "FEMALE" as const,
    personalPhone: "9876500001",
    workPhone: null,
    personalEmail: null,
    workEmail: null,
    address: null,
    emergencyContact: null,
    departmentId: deptId,
    designationId: teachingDesigId,
    appointmentType: "PERMANENT" as const,
    joiningDate: "2026-06-01",
    confirmationDate: null,
    reportsToId: null,
    ...over,
  });
  async function register(over: Record<string, unknown> = {}) {
    const r = await m.registerEmployee(hr, base(over) as Parameters<typeof m.registerEmployee>[1]);
    employeeIds.push(r.id);
    ledger!.record("employee", r.id);
    return r;
  }

  beforeAll(async () => {
    await (await import("./catalog-setup")).ensureCatalog();
    ledger = await RunLedger.begin(prismaRunner(m.prisma), run, "hr-core");
    const [h, sa, lib, pr, acc, t] = await Promise.all([user("hr", "HR_MANAGER"), user("sa", "SCHOOL_ADMIN"), user("lib", "LIBRARIAN"), user("pr", "PRINCIPAL"), user("acc", "ACCOUNTANT"), user("t", "TEACHER")]);
    [hr, schoolAdmin, librarian, principal, accountant, teacher] = await Promise.all([h, sa, lib, pr, acc, t].map((u) => ctxFor(u.id)));
    deptId = recordOwn("department", await m.createDepartment(hr, { code: `${tag}-SCI`, name: `${run} Science` }));
    inactiveDeptId = recordOwn("department", await m.createDepartment(hr, { code: `${tag}-OLD`, name: `${run} Old` }));
    await m.setDepartmentActive(hr, { id: inactiveDeptId, version: 1, active: false });
    teachingDesigId = recordOwn("designation", await m.createDesignation(hr, { code: `${tag}-TGT`, name: `${run} TGT`, staffType: "TEACHING" }));
    officeDesigId = recordOwn("designation", await m.createDesignation(hr, { code: `${tag}-CLK`, name: `${run} Clerk`, staffType: "NON_TEACHING" }));
  }, 120_000);

  afterAll(async () => {
    const { prisma } = m;
    if (!prisma) return;
    try {
      if (!ledger) return; // beforeAll failed before anything was created
      const db = prismaRunner(prisma);
      const emps = ledger.ids("employee");
      // Exact ids only, leaves first: the employees' service events (found through the run's own employees), the
      // reports-to links between run employees (RESTRICT), the employees, the master data, then the users.
      const events = await discoverIds(db, ledger, "employee_service_event", [{ column: "employee_id", in: emps }]);
      ledger.record("employee_service_event", ...events);
      await protectedCleanup(db, ledger, [
        await idStep(db, ledger, "employee_service_event", events, [{ column: "employee_id", in: emps }]),
        await clearColumnStep(db, ledger, "employee", "reports_to_id", emps),
        await idStep(db, ledger, "employee", emps),
        await idStep(db, ledger, "designation", ledger.ids("designation")),
        await idStep(db, ledger, "department", ledger.ids("department")),
        ...(await ledgerUserSteps(db, ledger)),
      ]);
    } finally {
      await prisma.$disconnect();
    }
  }, 120_000);

  it("registration: permanent code from the joining year, staff type from the designation, JOINED event, audit without personal data", async () => {
    const r = await register({ personalEmail: "synthetic@example.invalid", address: { line1: "1 Demo Road", line2: null, city: "Demo City", district: null, state: "Demo State", pinCode: "793001", country: "India" } });
    // The code follows the format configured in Settings (Test is a copy of development, whose format can differ
    // from the default), with the joining year as {YYYY}.
    const settings = await m.readEmployeeSettings(m.prisma);
    const plan = m.planEmployeeCode({ configuredFormat: settings.employeeCodeFormat, joiningDate: new Date("2026-06-01T00:00:00.000Z"), schoolCode: settings.shortCode });
    expect(r.employeeCode).toBe(m.renderEmployeeCode(plan, seqOf(r.employeeCode)));
    const row = await m.prisma.employee.findUniqueOrThrow({ where: { id: r.id } });
    expect(row).toMatchObject({ staffType: "TEACHING", employmentStatus: "ACTIVE", fullName: `Synthetic Staff ${run}`, version: 1 });
    const events = await m.prisma.employeeServiceEvent.findMany({ where: { employeeId: r.id } });
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ eventType: "JOINED", actedById: hr.userId });
    const log = await m.prisma.auditLog.findFirstOrThrow({ where: { action: "employee.create", entityId: r.id } });
    const text = JSON.stringify({ action: log.action, before: log.before, after: log.after }); // id is a BigInt
    for (const secret of ["Synthetic", "9876500001", "synthetic@example.invalid", "1985-04-10", "Demo Road"]) expect(text, secret).not.toContain(secret);
    expect(text).toContain(r.employeeCode);
  });

  it("20 parallel registrations get 20 distinct, gap-free codes", async () => {
    const results = await Promise.all(Array.from({ length: 20 }, (_, i) => register({ personalPhone: `98765${String(100000 + i).slice(1)}`, designationId: officeDesigId })));
    const seqs = results.map((r) => seqOf(r.employeeCode)).sort((a, b) => a - b);
    expect(new Set(seqs).size).toBe(20);
    expect(seqs[19] - seqs[0]).toBe(19);
    for (const r of results) expect(await m.prisma.employee.findUniqueOrThrow({ where: { id: r.id }, select: { staffType: true } })).toEqual({ staffType: "NON_TEACHING" });
  }, 300_000);

  it("refuses inactive master data, a leaver as manager and impossible dates — nothing written, no code consumed", async () => {
    const before = await m.prisma.employee.count();
    await expect(register({ departmentId: inactiveDeptId })).rejects.toMatchObject({ details: [{ path: "departmentId" }] });
    const leaver = await register();
    await m.prisma.employee.update({ where: { id: leaver.id }, data: { employmentStatus: "RESIGNED", leavingDate: new Date("2026-09-01T00:00:00.000Z"), leavingReason: "Synthetic" } });
    await expect(register({ reportsToId: leaver.id })).rejects.toMatchObject({ details: [{ path: "reportsToId" }] });
    await expect(register({ dob: "2026-06-01" })).rejects.toBeInstanceOf(m.ValidationError);
    expect(await m.prisma.employee.count()).toBe(before + 1);
    const next = await register();
    expect(Number(next.employeeCode.split("-")[2])).toBe(Number(leaver.employeeCode.split("-")[2]) + 1);
  });

  it("tiers: Librarian sees directory fields only; Principal sees personal details; Accountant and Teacher get 403", async () => {
    const r = await register({ personalEmail: "tier@example.invalid" });
    const dir = await m.getEmployee(librarian, r.id);
    expect(dir.tier).toBe("directory");
    expect(dir).not.toHaveProperty("dob");
    expect(dir).not.toHaveProperty("personalPhone");
    expect(dir).not.toHaveProperty("address");
    const full = await m.getEmployee(principal, r.id);
    expect(full).toMatchObject({ tier: "personal", personalEmail: "tier@example.invalid" });
    for (const ctx of [accountant, teacher]) {
      // Phase 3A-M3b: both hold employee.read at SELF ("My profile"), so someone else's record is NotFound — the same
      // answer as a missing id; the directory is NotFound too (hr.policy employeeReadAccess); registration stays 403.
      await expect(m.getEmployee(ctx, r.id)).rejects.toBeInstanceOf(m.NotFoundError);
      await expect(m.listEmployees(ctx, { page: 1, pageSize: 25 })).rejects.toBeInstanceOf(m.NotFoundError);
      await expect(m.registerEmployee(ctx, base() as Parameters<typeof m.registerEmployee>[1])).rejects.toBeInstanceOf(m.ForbiddenError);
      await expect(m.createDepartment(ctx, { code: `${tag}-X`, name: `${run} X` })).rejects.toBeInstanceOf(m.ForbiddenError);
    }
    await expect(m.getEmployee(principal, "missing-id")).rejects.toBeInstanceOf(m.NotFoundError);
  });

  it("directory search: name and code for everyone; personal phone only for the personal tier", async () => {
    const r = await register({ personalPhone: "9876512345", lastName: `Searchable ${run}` });
    const byName = await m.listEmployees(librarian, { q: `searchable ${run}`, page: 1, pageSize: 25 });
    expect(byName.rows.map((x) => x.id)).toEqual([r.id]);
    expect(byName.rows[0]).not.toHaveProperty("personalPhone");
    expect((await m.listEmployees(librarian, { q: r.employeeCode, page: 1, pageSize: 25 })).rows.map((x) => x.id)).toEqual([r.id]);
    expect((await m.listEmployees(librarian, { q: "98765 12345", page: 1, pageSize: 25 })).total).toBe(0);
    expect((await m.listEmployees(hr, { q: "98765 12345", page: 1, pageSize: 25 })).rows.map((x) => x.id)).toEqual([r.id]);
  });

  it("field-level edits: version conflicts refused, names re-normalized, audit redacted; School Admin may edit (Q1)", async () => {
    const r = await register();
    await m.updateEmployeePersonal(schoolAdmin, { id: r.id, version: 1, firstName: "Renamed", middleName: null, lastName: `Staff ${run}`, dob: "1986-01-01", gender: "FEMALE" });
    const row = await m.prisma.employee.findUniqueOrThrow({ where: { id: r.id } });
    expect(row).toMatchObject({ version: 2, fullName: `Renamed Staff ${run}`, fullNameNormalized: `renamed staff ${run}` });
    await expect(m.updateEmployeePersonal(hr, { id: r.id, version: 1, firstName: "Stale", middleName: null, lastName: null, dob: "1986-01-01", gender: "FEMALE" })).rejects.toBeInstanceOf(m.ConflictError);
    const log = await m.prisma.auditLog.findFirstOrThrow({ where: { action: "employee.update_personal", entityId: r.id } });
    expect(JSON.stringify({ before: log.before, after: log.after })).not.toContain("Renamed");
    expect(log.after).toMatchObject({ firstName: "[REDACTED]", dob: "[REDACTED]", version: 2 });
    await m.updateEmployeeContact(hr, { id: r.id, version: 2, personalPhone: "9876500009", workPhone: null, personalEmail: null, workEmail: "work@example.invalid", address: null, emergencyContact: { name: "Synthetic Contact", relation: "Spouse", phone: "9123456780" } });
    expect(await m.prisma.employee.findUniqueOrThrow({ where: { id: r.id }, select: { version: true, workEmail: true } })).toEqual({ version: 3, workEmail: "work@example.invalid" });
    await expect(m.updateEmployeePersonal(librarian, { id: r.id, version: 3, firstName: "X", middleName: null, lastName: null, dob: "1986-01-01", gender: "FEMALE" })).rejects.toBeInstanceOf(m.ForbiddenError);
  });

  it("master data: Unicode names unique by key (composed = decomposed), codes and staff type fixed once used, deactivate", async () => {
    // Input reaches the service through the action's Zod schema (NFC, trimmed), as in the app. The same name typed
    // composed (U+0958) and decomposed (U+0915 U+093C) is one name.
    const newDept = (code: string, name: string) => m.createDepartment(hr, m.createDepartmentSchema.parse({ code, name }));
    recordOwn("department", await newDept(`${tag}-HIN`, `${run} क़ानून`));
    await expect(newDept(`${tag}-HIN2`, `${run} क़ानून`)).rejects.toThrow(/already exists/);
    await expect(m.createDepartment(hr, { code: `${tag}-SCI`, name: `${run} Other` })).rejects.toThrow(/code/);
    const desig = (await m.listDesignations(hr, { includeInactive: true })).find((d) => d.id === teachingDesigId)!;
    await expect(m.updateDesignation(hr, { id: teachingDesigId, version: desig.version, code: desig.code, name: desig.name, staffType: "NON_TEACHING" })).rejects.toThrow(/staff type/);
    const dept = (await m.listDepartments(hr)).find((d) => d.id === deptId)!;
    await expect(m.updateDepartment(hr, { id: deptId, version: dept.version, code: `${tag}-SC2`, name: dept.name })).rejects.toThrow(/code can't change/);
    await m.updateDepartment(hr, { id: deptId, version: dept.version, code: dept.code, name: `${run} Sciences` });
    expect((await m.listDepartments(librarian)).find((d) => d.id === deptId)?.name).toBe(`${run} Sciences`);
  });

  it("database CHECKs back the service rules (a direct write can't bypass them)", async () => {
    const r = await register();
    await expect(m.prisma.employee.update({ where: { id: r.id }, data: { employmentStatus: "RETIRED" } })).rejects.toThrow(); // leaving status needs a date + reason
    await expect(m.prisma.employee.update({ where: { id: r.id }, data: { reportsToId: r.id } })).rejects.toThrow(); // no self-reporting
    await expect(m.prisma.department.create({ data: { code: `${tag}-ZW`, name: "Sci​ence", nameKey: "science-zw" } })).rejects.toThrow(); // zero-width space
  });

  it("writes nothing outside this run's rows", async () => {
    const touched = await m.prisma.auditLog.findMany({ where: { at: { gte: startedAt }, entityType: { in: ["Employee", "Department", "Designation"] } }, select: { entityId: true } });
    const own = new Set([...employeeIds, deptId, inactiveDeptId, teachingDesigId, officeDesigId]);
    const ownDepts = (await m.prisma.department.findMany({ where: { code: { startsWith: `${tag}-` } }, select: { id: true } })).map((d) => d.id);
    for (const id of ownDepts) own.add(id);
    expect(touched.filter((t) => !own.has(t.entityId ?? ""))).toEqual([]);
  });
});
