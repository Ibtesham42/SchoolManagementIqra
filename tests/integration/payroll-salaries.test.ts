import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { integrationEnabled } from "../test-scope";
import { discoverIds, idStep, ledgerUserSteps, protectedCleanup } from "./run-cleanup";
import { prismaRunner, RunLedger } from "./run-ledger";
import { linkTeachingEmployee, staffFixtureSteps } from "./staff-fixture";

/**
 * Phase 3C-M2 employee salaries (maker-checker, P7) against real Postgres (Neon Test branch only, behind the S-05
 * target guard; skipped without TEST_DATABASE_URL). Real partial unique indexes, CHECKs, locks, versions and audit rows.
 * Synthetic data; removed in afterAll by exact id (only rows this run created) except audit rows (append-only, S-07).
 */
const enabled = integrationEnabled();

const load = async () => ({
  ...(await import("@/lib/db")),
  ...(await import("@/lib/auth/session")),
  ...(await import("@/lib/errors")),
  ...(await import("@/modules/payroll/salaries.service")),
});
const m = enabled ? await load() : (null as unknown as Awaited<ReturnType<typeof load>>);

describe.skipIf(!enabled)("payroll employee salaries (integration)", () => {
  const run = `sl${Date.now().toString(36)}`;
  const tag = Math.random().toString(36).slice(2, 6).toUpperCase();
  let Y = 0; // set in beforeAll: the first year still open for salary changes on Test
  type Ctx = NonNullable<Awaited<ReturnType<typeof m.validateSessionToken>>>;
  let hr: Ctx, principal: Ctx, accountant: Ctx;
  let empHr: string, empP: string, empT: string, structureId: string;
  /** Exact ids this run created (owner rule 2026-12-16): afterAll deletes only these and rows found through them. */
  let ledger: RunLedger | undefined;

  async function user(suffix: string, roleKey: string) {
    const role = await m.prisma.role.findUniqueOrThrow({ where: { key: roleKey } });
    const u = await m.prisma.user.create({ data: { username: `${run}-${suffix}`, displayName: `Synthetic ${suffix}`, passwordHash: "x", roles: { create: { roleId: role.id } } } });
    ledger!.record("user", u.id);
    return u;
  }
  const ctxOf = async (id: string) => (await m.validateSessionToken((await m.createSession(id, { long: false })).token))!;

  beforeAll(async () => {
    await (await import("./catalog-setup")).ensureCatalog();
    ledger = await RunLedger.begin(prismaRunner(m.prisma), run, "payroll-salaries");
    // Salaries may start at most 12 months ahead, and every approved / paid payroll month on or after a month closes it
    // (P5, P16), school-wide. So: the year after the last approved / paid payroll month on Test (never before the
    // fixture staff joined, 2020-06), and it must still fit inside the 12-month limit.
    const last = await m.prisma.payrollRun.findFirst({ where: { status: { in: ["APPROVED", "PAID"] } }, orderBy: { month: "desc" }, select: { month: true } });
    Y = Math.max(2021, (last?.month.getUTCFullYear() ?? 0) + 1);
    const limit = new Date();
    limit.setUTCMonth(limit.getUTCMonth() + 12);
    if (`${Y}-07` > limit.toISOString().slice(0, 7)) {
      throw new Error(`No payroll year is open on Test (last approved / paid month ${last?.month.toISOString().slice(0, 7)}); remove leftover payroll runs.`);
    }
    const [h, p, a, t] = [await user("hr", "HR_MANAGER"), await user("pr", "PRINCIPAL"), await user("acc", "ACCOUNTANT"), await user("t", "TEACHER")];
    empHr = await linkTeachingEmployee(m.prisma, tag, h.id, { staffType: "NON_TEACHING", ledger });
    empP = await linkTeachingEmployee(m.prisma, tag, p.id, { ledger });
    await linkTeachingEmployee(m.prisma, tag, a.id, { staffType: "NON_TEACHING", ledger });
    empT = await linkTeachingEmployee(m.prisma, tag, t.id, { ledger });
    [hr, principal, accountant] = [await ctxOf(h.id), await ctxOf(p.id), await ctxOf(a.id)];
    structureId = (await m.prisma.salaryStructure.create({ data: { name: `${run} Teaching`, nameKey: `${run} teaching` } })).id;
    ledger.record("salary_structure", structureId);
  }, 180_000);

  afterAll(async () => {
    const { prisma } = m;
    if (!prisma) return;
    try {
      if (!ledger) return; // beforeAll failed before anything was created
      const db = prismaRunner(prisma);
      // Salary proposals the service created: on this run's structure AND for this run's employees.
      const salaryOwner = [
        { column: "structure_id", in: ledger.ids("salary_structure") },
        { column: "employee_id", in: ledger.ids("employee") },
      ];
      const salaries = await discoverIds(db, ledger, "employee_salary", salaryOwner);
      ledger.record("employee_salary", ...salaries);
      // Only the payroll run this suite created (never "every run in year Y").
      await protectedCleanup(db, ledger, [
        await idStep(db, ledger, "payroll_run", ledger.ids("payroll_run")),
        await idStep(db, ledger, "employee_salary", salaries, salaryOwner),
        await idStep(db, ledger, "salary_structure", ledger.ids("salary_structure")),
        ...(await staffFixtureSteps(db, ledger)),
        ...(await ledgerUserSteps(db, ledger)),
      ]);
    } finally {
      await prisma.$disconnect();
    }
  }, 180_000);

  it("HR proposes, the Principal approves; one pending proposal per employee; audit never holds the amount", async () => {
    const p = await m.proposeSalary(hr, { employeeId: empT, structureId, basic: "30000.50", effectiveFrom: `${Y}-04` });
    await expect(m.proposeSalary(hr, { employeeId: empT, structureId, basic: "31000", effectiveFrom: `${Y}-05` })).rejects.toThrow(/pending proposal/);
    const pending = await m.listPendingSalaries(principal);
    const row = pending.find((x) => x.id === p.id)!;
    expect(row.basic.toFixed(2)).toBe("30000.50");
    await m.decideSalary(principal, { id: p.id, version: row.version, decision: "APPROVE", note: "" });
    const history = (await m.getEmployeeSalaries(accountant, empT)).history;
    expect(history[0]).toMatchObject({ status: "APPROVED" });
    const logs = await m.prisma.auditLog.findMany({ where: { entityId: p.id }, select: { action: true, before: true, after: true } });
    expect(logs.map((l) => l.action).sort()).toEqual(["employee_salary.approve", "employee_salary.propose"]);
    expect(JSON.stringify(logs)).not.toContain("30000");
  });

  it("separation of duties: own salary refused for proposer and approver; a decided proposal can't be decided again", async () => {
    await expect(m.proposeSalary(hr, { employeeId: empHr, structureId, basic: "40000", effectiveFrom: `${Y}-04` })).rejects.toThrow(/your own salary/);
    const p = await m.proposeSalary(hr, { employeeId: empP, structureId, basic: "50000", effectiveFrom: `${Y}-04` });
    await expect(m.decideSalary(principal, { id: p.id, version: 1, decision: "APPROVE", note: "" })).rejects.toThrow(/your own salary/);
    await expect(m.listPendingSalaries(principal)).resolves.not.toContainEqual(expect.objectContaining({ id: p.id }));
    await m.withdrawSalary(hr, { id: p.id, version: 1 });
    await expect(m.decideSalary(principal, { id: p.id, version: 2, decision: "APPROVE", note: "" })).rejects.toThrow(/your own salary|already been decided/);
  });

  it("a rejection keeps the note; one approved salary per employee and month; months with an approved payroll are closed", async () => {
    const p = await m.proposeSalary(hr, { employeeId: empT, structureId, basic: "32000", effectiveFrom: `${Y}-04` });
    await expect(m.decideSalary(principal, { id: p.id, version: 1, decision: "APPROVE", note: "" })).rejects.toThrow(/approved salary from that month/);
    await m.decideSalary(principal, { id: p.id, version: 1, decision: "REJECT", note: "Synthetic: same month as current" });
    expect((await m.getEmployeeSalaries(hr, empT)).history.find((h) => h.id === p.id)).toMatchObject({ status: "REJECTED", decisionNote: "Synthetic: same month as current" });
    const closed = await m.prisma.payrollRun.create({ data: { month: new Date(`${Y}-06-01`), status: "APPROVED", dayBasis: "WORKING_DAYS", preparedAt: new Date(), approvedAt: new Date() } });
    ledger!.record("payroll_run", closed.id);
    await expect(m.proposeSalary(hr, { employeeId: empT, structureId, basic: "33000", effectiveFrom: `${Y}-05` })).rejects.toThrow(/already approved/);
    expect((await m.proposeSalary(hr, { employeeId: empT, structureId, basic: "33000", effectiveFrom: `${Y}-07` })).id).toBeTruthy();
  });

  it("the database refuses a salary from mid-month and a negative basic (past the service)", async () => {
    await expect(m.prisma.employeeSalary.create({ data: { employeeId: empT, structureId, basic: 1, effectiveFrom: new Date(`${Y}-08-15`), status: "WITHDRAWN" } })).rejects.toThrow();
    await expect(m.prisma.employeeSalary.create({ data: { employeeId: empT, structureId, basic: -1, effectiveFrom: new Date(`${Y}-08-01`), status: "WITHDRAWN" } })).rejects.toThrow();
  });
});
