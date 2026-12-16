import { describe, expect, it } from "vitest";
import { buildPermissionMap, type AuthContext } from "@/lib/rbac/authorize";
import { normalizeGrant, ROLES, type PermissionKey, type Scope } from "@/lib/rbac/catalog";
import { canImportStudents, confirmStudentImport, previewStudentImport, studentImportTemplate } from "@/modules/students/student-import.service";
import { canonicalAdmissionNo, planStudentImport, STUDENT_IMPORT_EXAMPLE, STUDENT_IMPORT_HEADER, studentImportLookups, type StudentImportContext } from "@/modules/students/student-import.rules";

/** Phase 7F-M1 — student import planning (pure) and who may run it. */
const H = [...STUDENT_IMPORT_HEADER];
type Cells = Partial<Record<(typeof STUDENT_IMPORT_HEADER)[number], string>>;
const BASE: Cells = {
  "Admission No": "ADM/2019/0042",
  "First Name": "Asha",
  "Last Name": "Example",
  "Date of Birth": "2015-04-12",
  Gender: "Female",
  Class: "C05",
  Section: "A",
  "Admission Date": "2019-04-01",
  "Guardian Relation": "Mother",
  "Guardian Name": "Meera Example",
  "Guardian Phone": "98000 00000",
};
const row = (c: Cells) => H.map((h) => c[h] ?? "");
const table = (...rows: Cells[]) => [H, ...rows.map(row)];
const ctx = (over: Partial<StudentImportContext> = {}): StudentImportContext => ({
  sections: [
    { id: "sec-a", classCode: "C05", nameKey: "a", label: "C05-A", capacity: 40, activeCount: 0, usable: true },
    { id: "sec-b", classCode: "C05", nameKey: "b", label: "C05-B", capacity: 2, activeCount: 1, usable: true },
    { id: "sec-x", classCode: "C06", nameKey: "a", label: "C06-A", capacity: 40, activeCount: 0, usable: false },
  ],
  existing: [],
  guardians: [],
  today: "2026-12-15",
  ...over,
});
const messages = (t: string[][], c = ctx()) => planStudentImport(t, c).problems.map((p) => p.message).join(" | ");

describe("planStudentImport", () => {
  it("plans a valid row: admission number canonical, phone normalised, mother primary", () => {
    const plan = planStudentImport(table(BASE), ctx());
    expect(plan.fileProblem).toBeNull();
    expect(plan.problems).toEqual([]);
    expect(plan.students).toHaveLength(1);
    const s = plan.students[0]!;
    expect(s).toMatchObject({ row: 2, admissionNo: "ADM/2019/0042", fullName: "Asha Example", gender: "FEMALE", sectionId: "sec-a", dob: "2015-04-12" });
    expect(s.guardians).toEqual([{ key: "9800000000|meera example", relation: "MOTHER", isPrimary: true }]);
    expect(plan.guardians[0]).toMatchObject({ phone: "9800000000", matchesExisting: false });
    expect(plan.counts).toEqual({ rows: 1, students: 1, skipped: 0, newGuardians: 1, matchingExisting: 0 });
  });

  it("has no Aadhaar, medical or other sensitive column, and the example row fits the header", () => {
    expect(H.join(" ").toLowerCase()).not.toMatch(/aadhaar|medical|blood|allerg|religion|caste|income|bank|pan\b/);
    expect(STUDENT_IMPORT_EXAMPLE).toHaveLength(H.length);
  });

  it("re-running the same file skips students already imported (same admission number, name and DOB)", () => {
    const plan = planStudentImport(table(BASE), ctx({ existing: [{ admissionNo: "ADM/2019/0042", fullNameNormalized: "asha example", dob: "2015-04-12", studentCode: "S1", deleted: false }] }));
    expect(plan.problems).toEqual([]);
    expect(plan.students).toEqual([]);
    expect(plan.counts.skipped).toBe(1);
  });

  it("refuses an admission number held by someone else or by a removed record, and a person already in the ERP", () => {
    expect(messages(table(BASE), ctx({ existing: [{ admissionNo: "ADM/2019/0042", fullNameNormalized: "other child", dob: "2015-04-12", studentCode: "S9", deleted: false }] }))).toMatch(/belongs to another student \(S9\)/);
    expect(messages(table(BASE), ctx({ existing: [{ admissionNo: "ADM/2019/0042", fullNameNormalized: "asha example", dob: "2015-04-12", studentCode: "S9", deleted: true }] }))).toMatch(/removed student record/);
    expect(messages(table(BASE), ctx({ existing: [{ admissionNo: "OLD-1", fullNameNormalized: "asha example", dob: "2015-04-12", studentCode: "S2", deleted: false }] }))).toMatch(/already in the ERP as S2/);
  });

  it("finds in-file duplicates of admission number and of person", () => {
    expect(messages(table(BASE, { ...BASE, "First Name": "Bina" }))).toMatch(/also on row 2/);
    expect(messages(table(BASE, { ...BASE, "Admission No": "ADM/2019/0043" }))).toMatch(/Same name and date of birth as row 2/);
  });

  it("checks every field", () => {
    const cases: [Cells, RegExp][] = [
      [{ "Admission No": "ADM 2019 #1" }, /Admission No/],
      [{ "First Name": "" }, /First Name/],
      [{ "First Name": "A5ha" }, /First Name/],
      [{ "Date of Birth": "12/04/2015" }, /Date of Birth/],
      [{ "Date of Birth": "2027-01-01" }, /Date of Birth/],
      [{ Gender: "x" }, /Gender/],
      [{ Section: "Z" }, /No section "Z" in class C05/],
      [{ Class: "C06" }, /inactive/],
      [{ "Admission Date": "2014-01-01" }, /Admission Date/],
      [{ "Admission Date": "2027-01-01" }, /Admission Date/],
      [{ "Student Phone": "12345" }, /Student Phone/],
      [{ "Student Email": "nope" }, /Student Email/],
      [{ "Guardian Relation": "Uncle" }, /Guardian Relation/],
      [{ "Guardian Phone": "123" }, /Guardian Phone/],
      [{ "Second Guardian Name": "Ravi" }, /all three Second Guardian/],
      [{ "Second Guardian Relation": "Mother", "Second Guardian Name": "Ravi Example", "Second Guardian Phone": "9800000001" }, /both mother/],
      [{ "Second Guardian Relation": "Father", "Second Guardian Name": "Meera Example", "Second Guardian Phone": "9800000000" }, /same person/],
    ];
    for (const [over, re] of cases) expect(messages(table({ ...BASE, ...over })), JSON.stringify(over)).toMatch(re);
  });

  it("brothers and sisters in the file share one guardian; an existing guardian is never linked automatically (review M1)", () => {
    const sib = { ...BASE, "Admission No": "ADM/2020/0001", "First Name": "Bina", "Date of Birth": "2017-01-01", "Admission Date": "2020-04-01" };
    const plan = planStudentImport(table(BASE, sib), ctx());
    expect(plan.guardians).toHaveLength(1);
    expect(plan.counts).toMatchObject({ students: 2, newGuardians: 1 });
    const match = planStudentImport(table(BASE), ctx({ guardians: [{ id: "g1", nameKey: "meera example", phone: "9800000000" }, { id: "g2", nameKey: "someone else", phone: "9800000000" }] }));
    expect(match.problems).toEqual([]);
    expect(match.guardians[0]).toMatchObject({ matchesExisting: true });
    expect(match.guardians[0]).not.toHaveProperty("existingId");
    expect(match.counts).toMatchObject({ newGuardians: 1, matchingExisting: 1 });
  });

  it("respects section capacity (existing ACTIVE students + rows of the file)", () => {
    const one = { ...BASE, Section: "B" };
    expect(planStudentImport(table(one), ctx()).problems).toEqual([]);
    const two = { ...one, "Admission No": "X2", "First Name": "Bina" };
    const plan = planStudentImport(table(one, two), ctx());
    expect(plan.problems.map((p) => p.row)).toEqual([2, 3]);
    expect(plan.problems[0]!.message).toMatch(/would have 3 students; its capacity is 2/);
    expect(plan.students).toEqual([]);
  });

  it("refuses files with a bad header or no rows", () => {
    expect(planStudentImport([["Admission No", "First Name"]], ctx()).fileProblem).toMatch(/Missing columns/);
    expect(planStudentImport([[...H, "Aadhaar"]], ctx()).fileProblem).toMatch(/Unknown column: aadhaar/);
    expect(planStudentImport([H], ctx()).fileProblem).toMatch(/no rows/);
  });

  it("lists what to look up and canonicalises admission numbers", () => {
    expect(studentImportLookups(table(BASE, { ...BASE, "Admission No": "adm/2019/0043", "Second Guardian Phone": "+91 98000 00001" }))).toEqual({
      admissionNos: ["ADM/2019/0042", "ADM/2019/0043"],
      people: [{ fullNameNormalized: "asha example", dob: "2015-04-12" }, { fullNameNormalized: "asha example", dob: "2015-04-12" }],
      phones: ["9800000000", "9800000001"],
    });
    expect(canonicalAdmissionNo(" adm 19/7 ")).toBe("ADM19/7");
    expect(canonicalAdmissionNo("-1")).toBeNull();
    expect(canonicalAdmissionNo("A".repeat(33))).toBeNull();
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

describe("who may import students (admission.approve + student.create at ALL, never portal)", () => {
  const importers = ["SUPER_ADMIN", "SCHOOL_ADMIN"];
  for (const r of ROLES) {
    it(`${r.key}: ${importers.includes(r.key) ? "may" : "may not"} import`, async () => {
      const c = roleCtx(r.key);
      expect(canImportStudents(c)).toBe(importers.includes(r.key));
      if (!importers.includes(r.key)) {
        // Refused before any database access (no DB in unit tests).
        await expect(studentImportTemplate(c, "csv")).rejects.toThrow(/permission/);
        await expect(previewStudentImport(c, { sessionId: "x", bytes: new Uint8Array(), fileName: "a.csv" })).rejects.toThrow(/permission/);
        await expect(confirmStudentImport(c, { sessionId: "x", digest: "0".repeat(64), bytes: new Uint8Array(), fileName: "a.csv" })).rejects.toThrow(/permission/);
      }
    });
  }
  it("refuses a portal account, either permission alone, or a narrower scope", () => {
    expect(canImportStudents(roleCtx("SCHOOL_ADMIN", { portal: {} as never }))).toBe(false);
    expect(canImportStudents(ctxOf([{ key: "admission.approve", scope: "ALL" }]))).toBe(false);
    expect(canImportStudents(ctxOf([{ key: "student.create", scope: "ALL" }]))).toBe(false);
    expect(canImportStudents(ctxOf([{ key: "admission.approve", scope: "ALL" }, { key: "student.create", scope: "ASSIGNED" }]))).toBe(false);
    expect(canImportStudents(ctxOf([{ key: "admission.approve", scope: "ALL" }, { key: "student.create", scope: "ALL" }]))).toBe(true);
  });
  it("the template holds the header and the example row only", async () => {
    const t = await studentImportTemplate(roleCtx("SCHOOL_ADMIN"), "csv");
    const text = new TextDecoder().decode(t.body);
    expect(text.split(/\r?\n/).filter(Boolean)).toHaveLength(2);
    expect(text.startsWith("Admission No,First Name")).toBe(true);
  });
});
