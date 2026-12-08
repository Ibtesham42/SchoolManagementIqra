import { randomBytes } from "node:crypto";
import type pg from "pg";
import { FIXTURE_ID_RE } from "./e2e-clients";

/**
 * KI-031 UI audit (owner approval 2026-12-06): a synthetic employee with a salary structure, a salary and a DRAFT payroll
 * run with one slip, so the HR / payroll detail pages can be opened by ui-audit.spec on the Test branch. Every row has
 * a fixture id (FIXTURE_ID_RE) and obviously fake values; `removeHrFixtures` deletes only rows with fixture ids.
 * The run uses month 2099-12 (payroll_run.month is unique) so it can never collide with a real payroll month.
 */
export const AUDIT_PAYROLL_MONTH = "2099-12-01";
const fid = () => `e2e${randomBytes(10).toString("hex")}`;

export async function createHrFixture(client: pg.Client): Promise<{ employeeId: string; runId: string; slipId: string }> {
  const tag = randomBytes(3).toString("hex").toUpperCase();
  const [dept, desig, emp, struct, sal, run, slip] = [fid(), fid(), fid(), fid(), fid(), fid(), fid()];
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
  await client.query(`INSERT INTO payroll_run (id, month, updated_at) VALUES ($1, $2, now())`, [run, AUDIT_PAYROLL_MONTH]);
  await client.query(
    `INSERT INTO payroll_slip (id, run_id, employee_id, employee_salary_id, salary_snapshot, day_basis, month_days, off_rolls_days, lop_days, paid_days,
                               earnings, deductions, gross, total_deductions, net, updated_at)
     VALUES ($1, $2, $3, $4, $5, 'CALENDAR_DAYS', 31, 0, 0, 31, $6, '[]', 10000, 0, 10000, now())`,
    [slip, run, emp, sal, JSON.stringify({ structureName: `E2E Audit Structure ${tag}`, basic: "10000.00", items: [] }), JSON.stringify([{ code: "BASIC", name: "Basic", amount: "10000.00" }])],
  );
  return { employeeId: emp, runId: run, slipId: slip };
}

/** Removes the HR / payroll audit rows — fixture ids only, children first. */
export async function removeHrFixtures(client: pg.Client): Promise<void> {
  await client.query(`DELETE FROM payroll_slip WHERE id ~ $1 AND run_id ~ $1`, [FIXTURE_ID_RE]);
  await client.query(`DELETE FROM payroll_run WHERE id ~ $1 AND month = $2::date`, [FIXTURE_ID_RE, AUDIT_PAYROLL_MONTH]);
  await client.query(`DELETE FROM employee_salary WHERE id ~ $1 AND employee_id ~ $1`, [FIXTURE_ID_RE]);
  await client.query(`DELETE FROM salary_structure WHERE id ~ $1 AND name LIKE 'E2E Audit Structure %'`, [FIXTURE_ID_RE]);
  await client.query(`DELETE FROM employee WHERE id ~ $1 AND employee_code LIKE 'E2E-AUDIT-%'`, [FIXTURE_ID_RE]);
  await client.query(`DELETE FROM designation WHERE id ~ $1 AND name LIKE 'E2E Audit Designation %'`, [FIXTURE_ID_RE]);
  await client.query(`DELETE FROM department WHERE id ~ $1 AND name LIKE 'E2E Audit Department %'`, [FIXTURE_ID_RE]);
}
