import { dataRows, InFileKeys, isIsoDate, matchHeader, ProblemList, type ImportTable } from "@/lib/import/flow";
import { nameKeyOf } from "@/modules/academic/academic.rules";
import { fullNameOf, normalizeName } from "./person-fields";
import { dobField, nameField, optionalEmailField, optionalNameField, optionalPhoneField, optionalTextField, phoneField } from "./person.schemas";

/**
 * Phase 7F-M1 — pure planning of the go-live student import (O31, O32, ADR-056, ADR-059). One row per existing student,
 * already admitted before the ERP: the admission number is kept as written (legacy, verbatim), the student ID is
 * generated later by lib/sequence. Sensitive fields (Aadhaar, medical) are deliberately NOT columns — they are entered
 * on the student record with their own permissions. No I/O: the service supplies everything from the database.
 */
export const STUDENT_IMPORT_HEADER = [
  "Admission No",
  "First Name",
  "Middle Name",
  "Last Name",
  "Date of Birth",
  "Gender",
  "Class",
  "Section",
  "Admission Date",
  "Student Phone",
  "Student Email",
  "Guardian Relation",
  "Guardian Name",
  "Guardian Phone",
  "Guardian Email",
  "Guardian Occupation",
  "Second Guardian Relation",
  "Second Guardian Name",
  "Second Guardian Phone",
] as const;
export type StudentImportColumn = (typeof STUDENT_IMPORT_HEADER)[number];
const REQUIRED: readonly StudentImportColumn[] = ["Admission No", "First Name", "Date of Birth", "Gender", "Class", "Section", "Admission Date", "Guardian Relation", "Guardian Name", "Guardian Phone"];

export const STUDENT_IMPORT_EXAMPLE: readonly string[] = ["(example — delete this row) ADM/2019/0042", "Asha", "", "Example", "2015-04-12", "Female", "C05", "A", "2019-04-01", "", "", "Mother", "Meera Example", "9800000000", "", "", "Father", "Ravi Example", "9800000001"];

const GENDER: Record<string, "MALE" | "FEMALE" | "OTHER"> = { male: "MALE", m: "MALE", boy: "MALE", female: "FEMALE", f: "FEMALE", girl: "FEMALE", other: "OTHER" };
const RELATION: Record<string, "FATHER" | "MOTHER" | "GUARDIAN" | "OTHER"> = { father: "FATHER", mother: "MOTHER", guardian: "GUARDIAN", other: "OTHER" };

/** Admission numbers: NFKC, upper case, no spaces; letters, digits and / . - only, at most 32 (the column width). */
export function canonicalAdmissionNo(raw: string): string | null {
  const v = raw.normalize("NFKC").toUpperCase().replace(/\s+/g, "");
  return /^[A-Z0-9][A-Z0-9/.-]{0,31}$/.test(v) ? v : null;
}

export interface ImportSection {
  id: string;
  classCode: string;
  nameKey: string;
  label: string;
  capacity: number;
  activeCount: number;
  usable: boolean; // section and class active
}
export interface ExistingStudent {
  admissionNo: string;
  fullNameNormalized: string;
  dob: string;
  studentCode: string;
  /** Soft-deleted: its admission number stays taken (the unique index covers removed records). */
  deleted: boolean;
}
export interface ExistingGuardian {
  id: string;
  nameKey: string;
  phone: string;
}
export interface PlannedGuardian {
  /** Same key → one guardian (brothers and sisters in the file share their parents). */
  key: string;
  /**
   * Review 7F-M1 M1 (D9): an existing guardian with the same name and phone is NEVER linked automatically (shared family
   * phones and common names would attach a child to another family and open portal access). A new guardian is always
   * created; this flag only tells the preview to suggest linking by hand on the student page.
   */
  matchesExisting: boolean;
  name: string;
  phone: string;
  email: string | null;
  occupation: string | null;
}
export interface PlannedStudent {
  row: number;
  admissionNo: string;
  firstName: string;
  middleName: string | null;
  lastName: string | null;
  fullName: string;
  fullNameNormalized: string;
  dob: string;
  gender: "MALE" | "FEMALE" | "OTHER";
  phone: string | null;
  email: string | null;
  classCode: string;
  sectionId: string;
  admissionDate: string;
  guardians: { key: string; relation: "FATHER" | "MOTHER" | "GUARDIAN" | "OTHER"; isPrimary: boolean }[];
}
export interface StudentImportPlan {
  fileProblem: string | null;
  problems: { row: number; message: string }[];
  students: PlannedStudent[];
  guardians: PlannedGuardian[];
  counts: { rows: number; students: number; skipped: number; newGuardians: number; matchingExisting: number };
}

export interface StudentImportContext {
  sections: readonly ImportSection[];
  /** Existing students whose admission number, or name + date of birth, appears in the file (any status, not deleted). */
  existing: readonly ExistingStudent[];
  /** Existing guardians whose phone appears in the file (not deleted). */
  guardians: readonly ExistingGuardian[];
  today: string;
}

const parse = <T>(schema: { safeParse: (v: unknown) => { success: true; data: T } | { success: false; error: { issues: { message: string }[] } } }, v: string): { ok: true; v: T } | { ok: false; m: string } => {
  const r = schema.safeParse(v);
  return r.success ? { ok: true, v: r.data } : { ok: false, m: r.error.issues[0]?.message ?? "Check this value." };
};
const guardianKey = (nameKey: string, phone: string) => `${phone}|${nameKey}`;

export function planStudentImport(table: ImportTable, input: StudentImportContext): StudentImportPlan {
  const empty = (fileProblem: string): StudentImportPlan => ({ fileProblem, problems: [], students: [], guardians: [], counts: { rows: 0, students: 0, skipped: 0, newGuardians: 0, matchingExisting: 0 } });
  const match = matchHeader(table, STUDENT_IMPORT_HEADER, REQUIRED);
  if (match.problem) return empty(match.problem);

  const sectionByKey = new Map(input.sections.map((s) => [`${s.classCode}|${s.nameKey}`, s]));
  const byAdmission = new Map(input.existing.map((s) => [s.admissionNo, s]));
  const byPerson = new Map(input.existing.filter((s) => !s.deleted).map((s) => [`${s.fullNameNormalized}|${s.dob}`, s]));
  const existingGuardians = new Set(input.guardians.map((g) => guardianKey(g.nameKey, g.phone)));

  const problems = new ProblemList();
  const admissions = new InFileKeys();
  const people = new InFileKeys();
  const students: PlannedStudent[] = [];
  const guardians = new Map<string, PlannedGuardian>();
  const incoming = new Map<string, number>();
  let rows = 0;
  let skipped = 0;

  for (const { rowNo, get } of dataRows(table, match, STUDENT_IMPORT_HEADER)) {
    rows++;
    const bad = (m: string) => problems.add(rowNo, m);
    const admissionNo = canonicalAdmissionNo(get("Admission No"));
    if (!admissionNo) { bad("Admission No: letters, digits, / . - only; at most 32."); continue; }
    const first = admissions.seen(admissionNo, rowNo);
    if (first !== null) { bad(`Admission No ${admissionNo} is also on row ${first}.`); continue; }
    const firstName = parse(nameField("first name"), get("First Name"));
    const middleName = parse(optionalNameField("middle name"), get("Middle Name"));
    const lastName = parse(optionalNameField("last name"), get("Last Name"));
    if (!firstName.ok) { bad(`First Name: ${firstName.m}`); continue; }
    if (!middleName.ok || !lastName.ok) { bad(`Middle / Last Name: ${!middleName.ok ? middleName.m : (lastName as { m: string }).m}`); continue; }
    const fullName = fullNameOf(firstName.v, middleName.v, lastName.v);
    if (fullName.length > 185) { bad("The full name is longer than 185 characters."); continue; }
    const fullNameNormalized = normalizeName(fullName);
    const dob = parse(dobField, get("Date of Birth"));
    if (!dob.ok || dob.v >= input.today) { bad("Date of Birth must be a past date like 2015-04-12."); continue; }

    // Idempotent re-runs: the same admission number for the same person is "already imported", never a problem.
    const already = byAdmission.get(admissionNo);
    if (already) {
      if (already.deleted) { bad(`Admission No ${admissionNo} belonged to a removed student record and can't be reused.`); continue; }
      if (already.fullNameNormalized === fullNameNormalized && already.dob === dob.v) { skipped++; continue; }
      bad(`Admission No ${admissionNo} belongs to another student (${already.studentCode}).`);
      continue;
    }
    const personKey = `${fullNameNormalized}|${dob.v}`;
    const same = byPerson.get(personKey);
    if (same) { bad(`${fullName} (born ${dob.v}) is already in the ERP as ${same.studentCode}, admission no. ${same.admissionNo}.`); continue; }
    const twin = people.seen(personKey, rowNo);
    if (twin !== null) { bad(`Same name and date of birth as row ${twin}.`); continue; }

    const gender = GENDER[get("Gender").toLowerCase()];
    if (!gender) { bad("Gender must be Male, Female or Other."); continue; }
    const classCode = get("Class").toUpperCase();
    const section = sectionByKey.get(`${classCode}|${nameKeyOf(get("Section"))}`);
    if (!section) { bad(`No section "${get("Section")}" in class ${classCode || "(blank)"} for this session. Use the class code (like C05) and the section name.`); continue; }
    if (!section.usable) { bad(`Section ${section.label} is inactive.`); continue; }
    const admissionDate = get("Admission Date");
    if (!isIsoDate(admissionDate) || admissionDate > input.today || admissionDate <= dob.v) { bad("Admission Date must be a date like 2019-04-01, after the date of birth and not in the future."); continue; }
    const phone = parse(optionalPhoneField, get("Student Phone"));
    const email = parse(optionalEmailField, get("Student Email"));
    if (!phone.ok || !email.ok) { bad(!phone.ok ? `Student Phone: ${phone.m}` : `Student Email: ${(email as { m: string }).m}`); continue; }

    const planned: PlannedStudent["guardians"] = [];
    const rowGuardian = (relRaw: string, nameRaw: string, phoneRaw: string, emailRaw: string, occRaw: string, label: string, primary: boolean): boolean => {
      const relation = RELATION[relRaw.toLowerCase()];
      if (!relation) return (bad(`${label} Relation must be Father, Mother, Guardian or Other.`), false);
      const name = parse(nameField(`${label.toLowerCase()} name`, 120), nameRaw);
      if (!name.ok) return (bad(`${label} Name: ${name.m}`), false);
      const ph = parse(phoneField, phoneRaw);
      if (!ph.ok) return (bad(`${label} Phone: ${ph.m}`), false);
      const em = parse(optionalEmailField, emailRaw);
      const occ = parse(optionalTextField(80), occRaw);
      if (!em.ok || !occ.ok) return (bad(`${label} Email / Occupation: ${!em.ok ? em.m : (occ as { m: string }).m}`), false);
      const nk = normalizeName(name.v);
      const key = guardianKey(nk, ph.v);
      if (planned.some((p) => p.key === key)) return (bad("The second guardian is the same person as the first."), false);
      if (planned.some((p) => p.relation === relation && (relation === "FATHER" || relation === "MOTHER"))) return (bad(`Two guardians are both ${relRaw.toLowerCase()}.`), false);
      if (!guardians.has(key)) guardians.set(key, { key, matchesExisting: existingGuardians.has(key), name: name.v, phone: ph.v, email: em.v, occupation: occ.v });
      planned.push({ key, relation, isPrimary: primary });
      return true;
    };
    if (!rowGuardian(get("Guardian Relation"), get("Guardian Name"), get("Guardian Phone"), get("Guardian Email"), get("Guardian Occupation"), "Guardian", true)) continue;
    const second = [get("Second Guardian Relation"), get("Second Guardian Name"), get("Second Guardian Phone")];
    if (second.some((v) => v !== "")) {
      if (second.some((v) => v === "")) { bad("Fill all three Second Guardian columns, or leave all three blank."); continue; }
      if (!rowGuardian(second[0]!, second[1]!, second[2]!, "", "", "Second Guardian", false)) continue;
    }

    incoming.set(section.id, (incoming.get(section.id) ?? 0) + 1);
    students.push({
      row: rowNo,
      admissionNo,
      firstName: firstName.v,
      middleName: middleName.v,
      lastName: lastName.v,
      fullName,
      fullNameNormalized,
      dob: dob.v,
      gender,
      phone: phone.v,
      email: email.v,
      classCode,
      sectionId: section.id,
      admissionDate,
      guardians: planned,
    });
  }

  // Capacity is a hard limit (as at approval): every row of an over-full section is reported against the section.
  for (const s of input.sections) {
    const add = incoming.get(s.id) ?? 0;
    if (add > 0 && s.activeCount + add > s.capacity) {
      for (const st of students.filter((x) => x.sectionId === s.id)) problems.add(st.row, `Section ${s.label} would have ${s.activeCount + add} students; its capacity is ${s.capacity}. Raise the capacity or move students to another section.`);
    }
  }
  const ok = students.filter((s) => !problems.has(s.row));
  const used = new Set(ok.flatMap((s) => s.guardians.map((g) => g.key)));
  const planGuardians = [...guardians.values()].filter((g) => used.has(g.key));
  if (rows === 0) return empty("The file has no rows to import.");
  return {
    fileProblem: null,
    problems: problems.problems,
    students: ok,
    guardians: planGuardians,
    counts: { rows, students: ok.length, skipped, newGuardians: planGuardians.length, matchingExisting: planGuardians.filter((g) => g.matchesExisting).length },
  };
}

/** Admission numbers, names + dates of birth and guardian phones the file mentions — what the service must look up. */
export function studentImportLookups(table: ImportTable): { admissionNos: string[]; people: { fullNameNormalized: string; dob: string }[]; phones: string[] } {
  const match = matchHeader(table, STUDENT_IMPORT_HEADER, REQUIRED);
  if (match.problem) return { admissionNos: [], people: [], phones: [] };
  const admissionNos = new Set<string>();
  const people: { fullNameNormalized: string; dob: string }[] = [];
  const phones = new Set<string>();
  for (const { get } of dataRows(table, match, STUDENT_IMPORT_HEADER)) {
    const a = canonicalAdmissionNo(get("Admission No"));
    if (a) admissionNos.add(a);
    const f = nameField("x").safeParse(get("First Name"));
    const m = optionalNameField("x").safeParse(get("Middle Name"));
    const l = optionalNameField("x").safeParse(get("Last Name"));
    if (f.success && m.success && l.success && isIsoDate(get("Date of Birth"))) people.push({ fullNameNormalized: normalizeName(fullNameOf(f.data, m.data, l.data)), dob: get("Date of Birth") });
    for (const c of ["Guardian Phone", "Second Guardian Phone"] as const) {
      const p = phoneField.safeParse(get(c));
      if (p.success) phones.add(p.data);
    }
  }
  return { admissionNos: [...admissionNos], people, phones: [...phones] };
}

// ─── The time-limited Super Admin window (owner decision 2026-12-15, ADR-059) ─────────────────────────────────────────

/** The exception lasts exactly this long (the database CHECK allows at most 30 minutes). */
export const IMPORT_WINDOW_MINUTES = 30;
export const IMPORT_WINDOW_REASON = { min: 10, max: 500 } as const;

export interface ImportWindowFacts {
  id: string;
  openedById: string;
  expiresAt: Date;
  closedAt: Date | null;
}

/**
 * Why `importerId` may NOT import now, or null when they may. No open window (none, closed, or expired) → the normal
 * two-person admission approval applies; the Super Admin who opened the window can never be the importer.
 */
export function importWindowProblem(window: ImportWindowFacts | null, importerId: string, now: Date): string | null {
  if (!window || window.closedAt !== null || window.expiresAt.getTime() <= now.getTime())
    return "Student import is closed. Admit students through the admission form and its two-person approval, or ask a Super Admin to open a 30-minute import window.";
  if (window.openedById === importerId) return "You opened the import window, so another person must run the import (two people are always involved).";
  return null;
}
