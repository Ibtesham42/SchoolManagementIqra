import { randomBytes } from "node:crypto";
import type { Db } from "./run-cleanup";
import type { LedgerBuilder } from "./run-ledger";

/**
 * KI-031 UI audit (owner approval 2026-12-06): a synthetic employee with a salary structure, a salary and a DRAFT payroll
 * run with one slip, so the HR / payroll detail pages can be opened by ui-audit.spec on the Test branch. Every row gets
 * a run-scoped id recorded in the run ledger (run-ledger.ts) and obviously fake values; run-cleanup.ts removes them.
 * payroll_run.month is unique: the run takes the latest FREE month from 2099-12 back to 2090-01, so a month held by an
 * earlier run's preserved leftovers never blocks a new run (it is never a real payroll month).
 */
export async function auditPayrollMonth(client: Db): Promise<string> {
  const { rows } = await client.query<{ m: string }>(`SELECT to_char(month, 'YYYY-MM-DD') AS m FROM payroll_run WHERE month >= DATE '2090-01-01'`);
  const taken = new Set(rows.map((r) => r.m));
  for (let y = 2099; y >= 2090; y--) {
    for (let mo = 12; mo >= 1; mo--) {
      const m = `${y}-${String(mo).padStart(2, "0")}-01`;
      if (!taken.has(m)) return m;
    }
  }
  throw new Error("no free synthetic payroll month in 2090–2099 (too many preserved e2e leftovers)");
}

export async function createHrFixture(client: Db, ledger: LedgerBuilder): Promise<{ employeeId: string; runId: string; slipId: string; month: string }> {
  const tag = randomBytes(3).toString("hex").toUpperCase();
  const dept = ledger.id("department");
  const desig = ledger.id("designation");
  const emp = ledger.id("employee");
  const struct = ledger.id("salary_structure");
  const sal = ledger.id("employee_salary");
  const run = ledger.id("payroll_run");
  const slip = ledger.id("payroll_slip");
  const month = await auditPayrollMonth(client);
  await client.query(`INSERT INTO department (id, code, name, name_key, updated_at) VALUES ($1, $2, $3::text, lower($3::text), now())`, [dept, `E2E${tag}`, `E2E Audit Department ${tag}`]);
  await client.query(`INSERT INTO designation (id, code, name, name_key, staff_type, updated_at) VALUES ($1, $2, $3::text, lower($3::text), 'NON_TEACHING', now())`, [desig, `E2E${tag}`, `E2E Audit Designation ${tag}`]);
  await client.query(
    `INSERT INTO employee (id, employee_code, staff_type, appointment_type, first_name, full_name, full_name_normalized, dob, gender, personal_phone,
                           department_id, designation_id, joining_date, updated_at)
     VALUES ($1, $2, 'NON_TEACHING', 'CONTRACT', 'E2E', $3::text, lower($3::text), DATE '1990-01-01', 'OTHER', '0000000000', $4, $5, DATE '2020-04-01', now())`,
    [emp, `E2E-AUDIT-${tag}`, `E2E Audit Employee ${tag}`, dept, desig],
  );
  await client.query(`INSERT INTO salary_structure (id, name, name_key, updated_at) VALUES ($1, $2::text, lower($2::text), now())`, [struct, `E2E Audit Structure ${tag}`]);
  await client.query(`INSERT INTO employee_salary (id, employee_id, structure_id, basic, effective_from, updated_at) VALUES ($1, $2, $3, 10000, DATE '2020-04-01', now())`, [sal, emp, struct]);
  await client.query(`INSERT INTO payroll_run (id, month, updated_at) VALUES ($1, $2::date, now())`, [run, month]);
  await client.query(
    `INSERT INTO payroll_slip (id, run_id, employee_id, employee_salary_id, salary_snapshot, day_basis, month_days, off_rolls_days, lop_days, paid_days,
                               earnings, deductions, gross, total_deductions, net, updated_at)
     VALUES ($1, $2, $3, $4, $5, 'CALENDAR_DAYS', 31, 0, 0, 31, $6, '[]', 10000, 0, 10000, now())`,
    [slip, run, emp, sal, JSON.stringify({ structureName: `E2E Audit Structure ${tag}`, basic: "10000.00", items: [] }), JSON.stringify([{ code: "BASIC", name: "Basic", amount: "10000.00" }])],
  );
  return { employeeId: emp, runId: run, slipId: slip, month };
}
