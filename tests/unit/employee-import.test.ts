import { describe, expect, it } from "vitest";
import { buildPermissionMap, type AuthContext } from "@/lib/rbac/authorize";
import { normalizeGrant, ROLES, type PermissionKey, type Scope } from "@/lib/rbac/catalog";
import { canImportEmployees, confirmEmployeeImport, employeeImportTemplate, previewEmployeeImport } from "@/modules/hr/employee-import.service";
import { canonicalEmployeeCode, EMPLOYEE_IMPORT_EXAMPLE, EMPLOYEE_IMPORT_HEADER, employeeImportLookups, planEmployeeImport, type EmployeeImportContext } from "@/modules/hr/employee-import.rules";

/** Phase 7F-M2 — staff import planning (pure) and who may run it. */
const H = [...EMPLOYEE_IMPORT_HEADER];
type Cells = Partial<Record<(typeof EMPLOYEE_IMPORT_HEADER)[number], string>>;
const BASE: Cells = {
  "Employee Code": "T/0042",
  "First Name": "Kavita",
  "Last Name": "Example",
  "Date of Birth": "1985-07-20",
  Gender: "F",
  Department: "Academics",
  Designation: "TCH",
  "Appointment Type": "Part time",
  "Joining Date": "2012-06-01",
  "Personal Phone": "98000 00002",
};
const table = (...rows: Cells[]) => [H, ...rows.map((c) => H.map((h) => c[h] ?? ""))];
const ctx = (over: Partial<EmployeeImportContext> = {}): EmployeeImportContext => ({
  departments: [
    { id: "d1", code: "ACAD", nameKey: "academics", isActive: true },
    { id: "d2", code: "OLD", nameKey: "old dept", isActive: false },
  ],
  designations: [
    { id: "g1", code: "TCH", nameKey: "teacher", isActive: true, staffType: "TEACHING" },
    { id: "g2", code: "CLK", nameKey: "clerk", isActive: true, staffType: "NON_TEACHING" },
  ],
  existing: [],
  today: "2026-12-15",
  ...over,
});
const messages = (t: string[][], c = ctx()) => planEmployeeImport(t, c).problems.map((p) => p.message).join(" | ");

describe("planEmployeeImport", () => {
  it("plans a valid row: masters by name or code, staff type from the designation, phone normalised", () => {
    const plan = planEmployeeImport(table(BASE), ctx());
    expect(plan.problems).toEqual([]);
    expect(plan.employees[0]).toMatchObject({ employeeCode: "T/0042", fullName: "Kavita Example", gender: "FEMALE", departmentId: "d1", designationId: "g1", staffType: "TEACHING", appointmentType: "PART_TIME", personalPhone: "9800000002", confirmationDate: null });
    expect(plan.counts).toEqual({ rows: 1, employees: 1, skipped: 0, legacyCodes: 1, generatedCodes: 0 });
    expect(planEmployeeImport(table({ ...BASE, "Employee Code": "" }), ctx()).counts).toMatchObject({ legacyCodes: 0, generatedCodes: 1 });
  });

  it("has no PAN, bank, Aadhaar, salary or address column; the example row fits", () => {
    expect(H.join(" ").toLowerCase()).not.toMatch(/pan\b|bank|ifsc|account|aadhaar|salary|address|emergency/);
    expect(EMPLOYEE_IMPORT_EXAMPLE).toHaveLength(H.length);
    expect(planEmployeeImport([[...H, "PAN"]], ctx()).fileProblem).toMatch(/Unknown column: pan/);
  });

  it("is idempotent: same code + person, or a blank-code row of a person already there, is skipped", () => {
    const existing = [{ employeeCode: "T/0042", fullNameNormalized: "kavita example", dob: "1985-07-20", deleted: false }];
    expect(planEmployeeImport(table(BASE), ctx({ existing })).counts).toMatchObject({ employees: 0, skipped: 1 });
    const generated = [{ employeeCode: "EMP-2012-0001", fullNameNormalized: "kavita example", dob: "1985-07-20", deleted: false }];
    expect(planEmployeeImport(table({ ...BASE, "Employee Code": "" }), ctx({ existing: generated })).counts).toMatchObject({ employees: 0, skipped: 1 });
    expect(messages(table(BASE), ctx({ existing: generated }))).toMatch(/already a staff member with code EMP-2012-0001/);
  });

  it("refuses a code held by someone else or a removed record, and in-file duplicates", () => {
    expect(messages(table(BASE), ctx({ existing: [{ employeeCode: "T/0042", fullNameNormalized: "someone", dob: "1980-01-01", deleted: false }] }))).toMatch(/belongs to another staff member/);
    expect(messages(table(BASE), ctx({ existing: [{ employeeCode: "T/0042", fullNameNormalized: "kavita example", dob: "1985-07-20", deleted: true }] }))).toMatch(/removed staff record/);
    expect(messages(table(BASE, { ...BASE, "First Name": "Lata" }))).toMatch(/also on row 2/);
    expect(messages(table(BASE, { ...BASE, "Employee Code": "T/0043" }))).toMatch(/Same name and date of birth as row 2/);
  });

  it("checks every field", () => {
    const cases: [Cells, RegExp][] = [
      [{ "Employee Code": "T 42 #" }, /Employee Code/],
      [{ "First Name": "" }, /First Name/],
      [{ "Date of Birth": "1939-12-31" }, /Date of Birth/],
      [{ Gender: "?" }, /Gender/],
      [{ Department: "Sports" }, /No department "Sports"/],
      [{ Department: "Old dept" }, /inactive/],
      [{ Designation: "Driver" }, /No designation "Driver"/],
      [{ "Appointment Type": "Intern" }, /Appointment Type/],
      [{ "Joining Date": "1980-01-01" }, /Joining Date/],
      [{ "Joining Date": "2027-06-01" }, /Joining Date/],
      [{ "Confirmation Date": "2012-05-01" }, /Confirmation Date/],
      [{ "Personal Phone": "" }, /Personal Phone/],
      [{ "Work Phone": "12" }, /Work Phone/],
      [{ "Work Email": "x@" }, /Email/],
    ];
    for (const [over, re] of cases) expect(messages(table({ ...BASE, ...over })), JSON.stringify(over)).toMatch(re);
  });

  it("lists lookups and canonicalises codes", () => {
    expect(employeeImportLookups(table(BASE, { ...BASE, "Employee Code": " t/0043 ", "First Name": "Lata" }))).toEqual({ codes: ["T/0042", "T/0043"], names: ["kavita example", "lata example"] });
    expect(canonicalEmployeeCode("emp 2012 1")).toBe("EMP20121");
    expect(canonicalEmployeeCode("/x")).toBeNull();
  });
});

function roleCtx(roleKey: string, extra: Partial<AuthContext> = {}): AuthContext {
  const role = ROLES.find((r) => r.key === roleKey)!;
  const rows = role.grants.map(normalizeGrant).map((g) => ({ roleKey, isSystem: !!role.isSystem, permissionKey: g.key, scope: g.scope }));
  return { userId: "u", username: "u", displayName: "U", roleKeys: [roleKey], sessionId: "s", isSuperAdmin: roleKey === "SUPER_ADMIN", permissions: buildPermissionMap(rows), ...extra };
}
function ctxOf(grants: { key: PermissionKey; scope: Scope }[]): AuthContext {
  const rows = grants.map((g) => ({ roleKey: "X", isSystem: false, permissionKey: g.key, scope: g.scope }));
  return { userId: "u", username: "u", displayName: "U", roleKeys: ["X"], sessionId: "s", isSuperAdmin: false, permissions: buildPermissionMap(rows) };
}

describe("who may import staff (employee.manage + employee.read + employee.personal.read at ALL, never portal)", () => {
  const importers = ROLES.filter((r) => canImportEmployees(roleCtx(r.key))).map((r) => r.key);
  it("exactly the roles that can register an employee with personal details", () => {
    expect(importers.sort()).toEqual(["HR_MANAGER", "SCHOOL_ADMIN", "SUPER_ADMIN"]);
  });
  for (const r of ROLES.filter((x) => !importers.includes(x.key))) {
    it(`${r.key}: refused before any database access`, async () => {
      const c = roleCtx(r.key);
      await expect(employeeImportTemplate(c, "csv")).rejects.toThrow(/permission/);
      await expect(previewEmployeeImport(c, { bytes: new Uint8Array(), fileName: "a.csv" })).rejects.toThrow(/permission/);
      await expect(confirmEmployeeImport(c, { digest: "0".repeat(64), bytes: new Uint8Array(), fileName: "a.csv" })).rejects.toThrow(/permission/);
    });
  }
  it("refuses a portal account, a missing personal tier, or narrower scopes", () => {
    const full: { key: PermissionKey; scope: Scope }[] = [
      { key: "employee.manage", scope: "ALL" },
      { key: "employee.read", scope: "ALL" },
      { key: "employee.personal.read", scope: "ALL" },
    ];
    expect(canImportEmployees(ctxOf(full))).toBe(true);
    expect(canImportEmployees(roleCtx("HR_MANAGER", { portal: {} as never }))).toBe(false);
    expect(canImportEmployees(ctxOf(full.slice(0, 2)))).toBe(false);
    for (let i = 0; i < full.length; i++) expect(canImportEmployees(ctxOf(full.map((g, j) => (j === i ? { ...g, scope: "SELF" as Scope } : g))))).toBe(false);
  });
});
