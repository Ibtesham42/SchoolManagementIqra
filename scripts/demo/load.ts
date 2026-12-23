import { randomBytes, randomUUID } from "node:crypto";
import type { z } from "zod";
import { createSession, revokeAllSessions, validateSessionToken } from "../../src/lib/auth/session";
import { hashPassword } from "../../src/lib/auth/password";
import { todayInTimeZone } from "../../src/lib/format";
import { prisma, type Tx } from "../../src/lib/db";
import { toCsv } from "../../src/lib/csv";
import type { AuthContext } from "../../src/lib/rbac/authorize";
import { createClassSchema } from "../../src/modules/academic/academic.schemas";
import { assignTeacher } from "../../src/modules/academic/allocations.service";
import { addClassSubjects, listClassSubjects } from "../../src/modules/academic/class-subjects.service";
import { createClass } from "../../src/modules/academic/classes.service";
import { addExamSubjectsSchema, createExamSchema } from "../../src/modules/academic/examinations.schemas";
import { addExamSubjects, createExam, getExam, setExamStatus } from "../../src/modules/academic/examinations.service";
import { createCbseStyleScale } from "../../src/modules/academic/grading.service";
import { getMarksSheet, lockExamMarks, saveMarks, sheetAction } from "../../src/modules/academic/marks.service";
import { publishResults } from "../../src/modules/academic/results.service";
import { assignClassTeacher, createSection } from "../../src/modules/academic/sections.service";
import { createSubject } from "../../src/modules/academic/subjects.service";
import { saveDayPlanSchema } from "../../src/modules/academic/timetable.schemas";
import { getPeriodPlan, saveDayPlan, setSlot } from "../../src/modules/academic/timetable.service";
import { addSectionSchema, createPostSchema } from "../../src/modules/cms/cms.schemas";
import { addSection, ensureSystemPages, getPageForEdit, listPages, publishPage } from "../../src/modules/cms/cms.service";
import { createPost, getPostForEdit, publishPost } from "../../src/modules/cms/cms-posts.service";
import { collectSchema } from "../../src/modules/fees/collection.schemas";
import { collectPayment } from "../../src/modules/fees/collection.service";
import { issueInvoices, listInvoices } from "../../src/modules/fees/invoices.service";
import { createFeeCategory, createFeeInstallment, createFeeStructure } from "../../src/modules/fees/setup.service";
import { createEmployeeSchema } from "../../src/modules/hr/hr.schemas";
import { registerEmployee } from "../../src/modules/hr/employees.service";
import { createDepartment, createDesignation } from "../../src/modules/hr/master-data.service";
import { linkStaffAccount } from "../../src/modules/hr/staff-accounts.service";
import { markAttendanceDay } from "../../src/modules/hr/staff-attendance.service";
import { changeOwnPassword } from "../../src/modules/identity/password.service";
import { createUser } from "../../src/modules/identity/users.service";
import { createNotice, publishNotice } from "../../src/modules/notices/notices.service";
import { schoolProfileSchema } from "../../src/modules/settings/settings.schemas";
import { changeAcademicSessionStatus, createAcademicSession, setCurrentAcademicSession, updateFeeNumberFormats, updatePortalPaymentSettings, updateSchoolProfile } from "../../src/modules/settings/settings.service";
import { activateFamilyAccount, issueGuardianSlip, issueStudentSlip } from "../../src/modules/students/family-accounts.service";
import { getStudentDay, markStudentDay } from "../../src/modules/students/student-attendance.service";
import { STUDENT_IMPORT_HEADER } from "../../src/modules/students/student-import.rules";
import { closeImportWindow, confirmStudentImport, openImportWindow, previewStudentImport } from "../../src/modules/students/student-import.service";
import { planSeed, seedInTransaction } from "../../prisma/seed-core";
import * as D from "./data";
import { DEMO_LOGINS, type DemoLogin } from "./target";

/**
 * Fills an EMPTY demo database with made-up data by calling the ERP's own services, so every rule, number sequence and
 * audit entry is the real one. It never deletes or changes existing rows: a database that already holds people or a
 * school year is refused (to start again, the owner resets the demo branch). The caller has proved the target first.
 */
export class DemoLoadError extends Error {}

export interface DemoLoadOptions {
  passwords: Record<DemoLogin, string>;
  /** Re-checks the server's identity inside the first write transaction. */
  verifyIdentity(tx: Tx): Promise<void>;
  log(line: string): void;
}

const IP = "demo-loader";
const parse = <S extends z.ZodType>(schema: S, value: z.input<S>): z.output<S> => schema.parse(value);

/** Names of the kinds of record already present; anything but an untouched database is refused. */
export async function existingData(): Promise<string[]> {
  const counts = {
    users: await prisma.user.count(),
    employees: await prisma.employee.count(),
    students: await prisma.student.count(),
    guardians: await prisma.guardian.count(),
    "academic sessions": await prisma.academicSession.count(),
    "website pages": await prisma.cmsPage.count(),
  };
  return Object.entries(counts).filter(([, n]) => n > 0).map(([k]) => k);
}

async function login(userId: string): Promise<AuthContext> {
  const ctx = await validateSessionToken((await createSession(userId, { long: false, ipHash: IP })).token);
  if (!ctx) throw new DemoLoadError("A demo account could not be opened.");
  return ctx;
}

async function setPassword(userId: string, currentPassword: string, newPassword: string): Promise<void> {
  await changeOwnPassword(await login(userId), { currentPassword, newPassword, confirmPassword: newPassword });
}

export async function loadDemo(opts: DemoLoadOptions): Promise<Record<string, number>> {
  const found = await existingData();
  if (found.length) throw new DemoLoadError(`This database already has ${found.join(", ")}. The demo loader only fills an empty database. Nothing was written.`);

  const today = todayInTimeZone(D.PROFILE.timezone);
  const session = D.sessionFor(today);
  const userIds: string[] = [];

  // 1. Roles, permissions, settings row and the Super Admin (the same guarded seed as everywhere else).
  const firstPassword = randomBytes(24).toString("base64url");
  const superAdmin = { username: DEMO_LOGINS.admin, passwordHash: await hashPassword(firstPassword) };
  await prisma.$transaction((tx) => seedInTransaction(tx, { plan: planSeed(), superAdmin, verifyIdentity: opts.verifyIdentity }), { timeout: 60_000, maxWait: 15_000 });
  const adminId = (await prisma.user.findUniqueOrThrow({ where: { username: DEMO_LOGINS.admin }, select: { id: true } })).id;
  userIds.push(adminId);
  await setPassword(adminId, firstPassword, opts.passwords.admin);
  const admin = await login(adminId);
  opts.log("✓ roles, permissions and the demo Admin");

  // 2. School, school year, classes, subjects.
  await updateSchoolProfile(admin, parse(schoolProfileSchema, D.PROFILE as never));
  const year = await createAcademicSession(admin, { name: session.name, startDate: session.startDate, endDate: session.endDate });
  await changeAcademicSessionStatus(admin, year.id, "ACTIVE");
  await setCurrentAcademicSession(admin, year.id);
  await updateFeeNumberFormats(admin, { feeReceipt: "RCP/{YYYY}/{SEQ:5}", feeInvoice: "INV/{YYYY}/{SEQ:5}" });
  await updatePortalPaymentSettings(admin, { payeeName: "", vpa: "", leaverAccessDays: 180, studentAccounts: true, studentMinClassLevel: 6 });

  const subjectIds: string[] = [];
  for (const s of D.SUBJECTS) subjectIds.push((await createSubject(admin, { ...s, kind: "SCHOLASTIC" }))!.id);
  const classes: { id: string; level: number; monthlyFee: string; classSubjectIds: string[]; sections: { id: string; name: string }[] }[] = [];
  for (const [i, c] of D.CLASSES.entries()) {
    const cls = (await createClass(admin, parse(createClassSchema, { code: D.classCode(c.level), name: `Class ${c.level}`, numericLevel: c.level, displayOrder: i, defaultSectionCapacity: "40" })))!;
    await addClassSubjects(admin, { academicSessionId: year.id, classId: cls.id, subjectIds, isOptional: false });
    const items = (await listClassSubjects(admin, { academicSessionId: year.id, classId: cls.id })).items;
    const classSubjectIds = D.SUBJECTS.map((s) => items.find((x) => x.subject.code === s.code)!.id);
    const sections: { id: string; name: string }[] = [];
    for (const name of c.sections) sections.push({ id: (await createSection(admin, { academicSessionId: year.id, classId: cls.id, name, capacity: 40 }))!.id, name });
    classes.push({ id: cls.id, level: c.level, monthlyFee: c.monthlyFee, classSubjectIds, sections });
  }
  const sections = classes.flatMap((c) => c.sections.map((s) => ({ ...s, cls: c })));
  opts.log("✓ school profile, school year, classes and subjects");

  // 3. Staff and their logins. Accounts that are not demo logins keep an unknown one-time password.
  const account = async (username: string, displayName: string, role: string, password?: string) => {
    const { user, temporaryPassword } = await createUser(admin, { username, displayName, email: null, roleKeys: [role] } as never);
    userIds.push(user.id);
    if (password) await setPassword(user.id, temporaryPassword, password);
    return user.id;
  };
  const department = async (code: string, name: string) => (await createDepartment(admin, { code, name }))!.id;
  const designation = async (code: string, name: string, staffType: "TEACHING" | "NON_TEACHING") => (await createDesignation(admin, { code, name, staffType }))!.id;
  const teaching = await department("ACADEMICS", "Academics");
  const office = await department("OFFICE", "School Office");
  const designations: Record<string, string> = {
    TEACHER: await designation("TEACHER", "Teacher", "TEACHING"),
    PRINCIPAL: await designation("PRINCIPAL", "Principal", "TEACHING"),
    ACCOUNTANT: await designation("ACCOUNTANT", "Accountant", "NON_TEACHING"),
  };
  const employees: string[] = [];
  const hire = async (p: { firstName: string; lastName: string; gender: "MALE" | "FEMALE" }, departmentId: string, designationId: string) => {
    const n = employees.length;
    const input = parse(createEmployeeSchema, {
      firstName: p.firstName, middleName: "", lastName: p.lastName, dob: `${1978 + n}-06-15`, gender: p.gender,
      personalPhone: D.fakePhone(n + 1), workPhone: "", personalEmail: "", workEmail: "", address: null, emergencyContact: null,
      departmentId, designationId, appointmentType: "PERMANENT", joiningDate: session.startDate, confirmationDate: "", reportsToId: "",
    } as never);
    const { id } = await registerEmployee(admin, input);
    employees.push(id);
    return id;
  };
  const officeUsers: Record<string, string> = {};
  for (const p of D.OFFICE_STAFF) {
    const employeeId = await hire(p, p.login === "principal" ? teaching : office, designations[p.designation]);
    const userId = await account(DEMO_LOGINS[p.login], `${p.firstName} ${p.lastName}`, p.login === "principal" ? "PRINCIPAL" : "ACCOUNTANT", opts.passwords[p.login]);
    await linkStaffAccount(admin, { employeeId, userId });
    officeUsers[p.login] = userId;
  }
  const teachers: { employeeId: string; userId: string }[] = [];
  for (const [i, t] of D.TEACHERS.entries()) {
    const employeeId = await hire(t, teaching, designations.TEACHER);
    const isDemo = i === D.DEMO_TEACHER_INDEX;
    const userId = await account(isDemo ? DEMO_LOGINS.teacher : `teacher.${D.SUBJECTS[i].code.toLowerCase()}`, `${t.firstName} ${t.lastName}`, "CLASS_TEACHER", isDemo ? opts.passwords.teacher : undefined);
    await linkStaffAccount(admin, { employeeId, userId });
    teachers.push({ employeeId, userId });
  }
  // An unknown random password: the account does its part of the import, then nobody can sign in with it.
  const officeCtx = await login(await account("demo.office", "School Office", "SCHOOL_ADMIN", randomBytes(24).toString("base64url")));
  const principal = await login(officeUsers.principal);
  const accountant = await login(officeUsers.accountant);
  opts.log(`✓ ${employees.length} staff`);

  // 4. Class teachers (the demo teacher has Class 6 A), subject teachers and the Monday–Friday timetable.
  for (const [i, s] of sections.entries()) {
    const { version } = await prisma.section.findUniqueOrThrow({ where: { id: s.id }, select: { version: true } });
    await assignClassTeacher(admin, { id: s.id, version, userId: teachers[(D.DEMO_TEACHER_INDEX + i) % teachers.length].userId });
    for (const [k, classSubjectId] of s.cls.classSubjectIds.entries()) {
      await assignTeacher(admin, { sectionId: s.id, classSubjectId, employeeId: teachers[k].employeeId, version: null });
    }
  }
  for (const day of [1, 2, 3, 4, 5]) {
    const { fingerprint } = (await getPeriodPlan(admin, year.id)).days.find((d) => d.dayOfWeek === day)!;
    await saveDayPlan(admin, parse(saveDayPlanSchema, { academicSessionId: year.id, dayOfWeek: day, periods: D.PERIODS.map((p) => ({ ...p })), fingerprint }));
  }
  const plan = (await getPeriodPlan(admin, year.id)).days;
  for (const day of [1, 2, 3, 4, 5]) {
    const lessons = plan.find((d) => d.dayOfWeek === day)!.periods.filter((p) => p.kind === "TEACHING");
    // Rotating by section means no teacher is ever in two rooms at once (there are fewer sections than subjects).
    for (const [i, s] of sections.entries()) {
      for (const [k, period] of lessons.entries()) await setSlot(admin, { sectionId: s.id, periodId: period.id, classSubjectId: s.cls.classSubjectIds[(k + i + day) % D.SUBJECTS.length], version: null });
    }
  }
  opts.log("✓ subject teachers and timetable");

  // 5. Students, through the import screen's own two-person process.
  const students = D.demoStudents(session.startYear);
  const rows = students.map((s) => {
    const cells: Partial<Record<(typeof STUDENT_IMPORT_HEADER)[number], string>> = {
      "Admission No": s.admissionNo, "First Name": s.firstName, "Last Name": s.lastName, "Date of Birth": s.dob, Gender: s.gender,
      Class: D.classCode(s.level), Section: s.section, "Admission Date": session.startDate,
      "Guardian Relation": s.guardianRelation, "Guardian Name": s.guardianName, "Guardian Phone": s.guardianPhone,
    };
    return STUDENT_IMPORT_HEADER.map((h) => cells[h] ?? "");
  });
  const file = { bytes: new TextEncoder().encode(toCsv([...STUDENT_IMPORT_HEADER], rows)), fileName: "demo-students.csv" };
  const window = await openImportWindow(admin, { reason: "Loading the demo students" });
  const preview = await previewStudentImport(officeCtx, { sessionId: year.id, ...file });
  if (!preview.canConfirm) throw new DemoLoadError(`The demo student list was refused: ${preview.windowProblem ?? JSON.stringify(preview.plan).slice(0, 400)}`);
  await confirmStudentImport(officeCtx, { sessionId: year.id, digest: preview.digest, ...file });
  await closeImportWindow(admin, { id: window.id });
  opts.log(`✓ ${students.length} students with guardians`);

  // 6. Attendance for the last school days.
  const days = D.recentSchoolDays(today, session.startDate, 10);
  for (const [d, date] of days.entries()) {
    for (const [i, s] of sections.entries()) {
      const { roster, blocker } = await getStudentDay(admin, { sectionId: s.id, date });
      if (blocker) throw new DemoLoadError(`Attendance can't be marked: ${blocker}`);
      const entries = roster.map((r, k) => ({ enrollmentId: r.enrollmentId, status: D.attendanceStatus(i * D.STUDENTS_PER_SECTION + k, d), version: null }));
      await markStudentDay(admin, { sectionId: s.id, date, entries, reason: "" });
    }
    await markAttendanceDay(admin, { date, reason: "", entries: employees.map((employeeId, k) => ({ employeeId, status: (k + d) % 17 === 0 ? ("ABSENT" as const) : ("PRESENT" as const), checkIn: null, checkOut: null, version: null })) });
  }
  opts.log(`✓ attendance for ${days.length} days`);

  // 7. Fees: three quarters due so far at most; most families have paid, a few have not.
  const tuition = await createFeeCategory(admin, { code: "TUITION", name: "Tuition fee", kind: "REGULAR", appliesTo: "ALL" });
  const quarters = [
    { name: "Quarter 1", dueOn: `${session.startYear}-04-15` },
    { name: "Quarter 2", dueOn: `${session.startYear}-07-15` },
    { name: "Quarter 3", dueOn: `${session.startYear}-10-15` },
    { name: "Quarter 4", dueOn: `${session.startYear + 1}-01-15` },
  ];
  const installments: { id: string; dueOn: string }[] = [];
  for (const [i, q] of quarters.entries()) installments.push({ id: (await createFeeInstallment(admin, { academicSessionId: year.id, ...q, sortOrder: i }))!.id, dueOn: q.dueOn });
  const due = installments.filter((q, i) => i === 0 || q.dueOn <= today);
  let payments = 0;
  for (const c of classes) {
    const amount = (Number(c.monthlyFee) * 3).toFixed(2); // whole rupees: no rounding
    await createFeeStructure(admin, { academicSessionId: year.id, classId: c.id, name: `Class ${c.level} fees`, items: installments.map((q) => ({ categoryId: tuition!.id, installmentId: q.id, amount })) });
    for (const q of due) await issueInvoices(admin, { academicSessionId: year.id, classId: c.id, installmentId: q.id });
  }
  const paidQuarters = due.length > 1 ? due.slice(0, -1) : due;
  const owed = new Map<string, { ids: string[]; total: number }>();
  for (const q of paidQuarters) {
    for (const inv of await listInvoices(accountant, { academicSessionId: year.id, installmentId: q.id })) {
      const e = owed.get(inv.studentId) ?? { ids: [], total: 0 };
      e.ids.push(inv.id);
      e.total += Number(inv.balance);
      owed.set(inv.studentId, e);
    }
  }
  for (const [i, [studentId, o]] of [...owed].entries()) {
    if (i % 6 === 5) continue; // unpaid families, so the dues reports have something to show
    const cash = i % 2 === 0;
    await collectPayment(accountant, parse(collectSchema, {
      studentId, amount: o.total.toFixed(2), method: cash ? "CASH" : "UPI", transactionRef: cash ? "" : `DEMO${String(i + 1).padStart(8, "0")}`, bankName: "", instrumentDate: null,
      paidOn: today, invoiceIds: o.ids, waiveLateFeeInvoiceIds: [], waiveReason: "", idempotencyKey: randomUUID(),
    }));
    payments++;
  }
  opts.log(`✓ fee invoices and ${payments} payments`);

  // 8. One finished exam: the Admin enters and submits the marks, the Principal approves and publishes.
  const scale = await createCbseStyleScale(admin);
  const examDay = days[0] ?? session.startDate;
  const exam = (await createExam(admin, parse(createExamSchema, { academicSessionId: year.id, name: "Half-yearly examination", gradeScaleId: scale!.id, startDate: examDay, endDate: examDay })))!;
  const version = async () => (await prisma.examination.findUniqueOrThrow({ where: { id: exam.id }, select: { version: true } })).version;
  await addExamSubjects(admin, parse(addExamSubjectsSchema, {
    examinationId: exam.id, version: await version(), classSubjectIds: classes.flatMap((c) => c.classSubjectIds), examDate: examDay, maxTheory: "80", maxPractical: "", maxInternal: "20", passPercent: "33",
  } as never));
  await setExamStatus(admin, { id: exam.id, version: await version(), to: "SCHEDULED" });
  await setExamStatus(admin, { id: exam.id, version: await version(), to: "MARKS_ENTRY" });
  const examSubjects = await prisma.examSubject.findMany({ where: { examinationId: exam.id }, select: { id: true, classSubjectId: true } });
  for (const [i, s] of sections.entries()) {
    for (const [k, classSubjectId] of s.cls.classSubjectIds.entries()) {
      const ref = { examSubjectId: examSubjects.find((e) => e.classSubjectId === classSubjectId)!.id, sectionId: s.id };
      const sheetVersion = async () => (await getMarksSheet(admin, ref)).sheet!.version;
      const { rows: roster } = await getMarksSheet(admin, ref);
      await saveMarks(admin, {
        ...ref, sheetVersion: null, reason: "",
        entries: roster.map((r, n) => ({ enrollmentId: r.enrollmentId, status: "PRESENT" as const, theory: D.theoryMark(i * D.STUDENTS_PER_SECTION + n, k), practical: null, internal: String(12 + ((n + k) % 8)), version: null })),
      });
      await sheetAction(admin, { ...ref, sheetVersion: await sheetVersion(), action: "submit" });
      await sheetAction(principal, { ...ref, sheetVersion: await sheetVersion(), action: "approve" });
    }
  }
  await lockExamMarks(principal, { id: exam.id, version: await version() });
  await publishResults(principal, { id: exam.id, version: await version() });
  if ((await getExam(admin, exam.id)) === null) throw new DemoLoadError("The demo exam is missing.");
  opts.log("✓ one exam with published results");

  // 9. Notices and the public website.
  for (const n of D.NOTICES) {
    const { id } = (await createNotice(principal, { academicSessionId: year.id, ...n, scope: "SCHOOL", targetIds: [], publishAt: "", showUntil: "" }))!;
    const { version: v } = await prisma.notice.findUniqueOrThrow({ where: { id }, select: { version: true } });
    await publishNotice(principal, { id, version: v });
  }
  await ensureSystemPages(admin);
  const pages = await listPages(admin);
  for (const p of D.WEBSITE_PAGES) {
    const pageId = pages.find((x) => x.slug === p.slug)!.id;
    const pageVersion = async () => (await getPageForEdit(admin, pageId)).version;
    for (const s of p.sections) await addSection(admin, parse(addSectionSchema, { pageId, version: await pageVersion(), type: s.type, content: s.content }) as never);
    await publishPage(admin, { id: pageId, version: await pageVersion() } as never);
  }
  for (const p of D.WEBSITE_POSTS) {
    const event = p.eventInDays === undefined ? {} : { eventStartsAt: `${D.addDays(today, p.eventInDays)}T09:00`, eventEndsAt: `${D.addDays(today, p.eventInDays)}T12:00`, eventLocation: p.location };
    const { id } = await createPost(admin, parse(createPostSchema, { kind: p.kind, title: p.title, summary: p.summary, body: p.body, ...event }));
    await publishPost(admin, { id, version: (await getPostForEdit(admin, id)).version });
  }
  opts.log("✓ notices and public website");

  // 10. Parent and student logins for the first Class 6 A child, activated exactly as a family would.
  const child = await prisma.student.findFirstOrThrow({ where: { admissionNo: students[0].admissionNo }, select: { id: true, guardians: { select: { guardianId: true } } } });
  const activate = async (username: string, code: string, password: string) => {
    await activateFamilyAccount({ username, code, dob: students[0].dob, consent: true, newPassword: password, confirmPassword: password }, { ipHash: IP });
    userIds.push((await prisma.user.findUniqueOrThrow({ where: { username }, select: { id: true } })).id);
  };
  const [parentSlip] = await issueGuardianSlip(officeCtx, { studentId: child.id, guardianId: child.guardians[0].guardianId, mode: "create", username: DEMO_LOGINS.parent });
  await activate(DEMO_LOGINS.parent, parentSlip.code, opts.passwords.parent);
  const studentSlip = await issueStudentSlip(officeCtx, { studentId: child.id, mode: "create", username: DEMO_LOGINS.student });
  await activate(DEMO_LOGINS.student, (Array.isArray(studentSlip) ? studentSlip[0] : studentSlip).code, opts.passwords.student);
  opts.log("✓ parent and student logins");

  for (const id of userIds) await revokeAllSessions(id); // nobody stays signed in from this run
  return { staff: employees.length, students: students.length, sections: sections.length, attendanceDays: days.length, payments, pages: D.WEBSITE_PAGES.length, posts: D.WEBSITE_POSTS.length };
}
