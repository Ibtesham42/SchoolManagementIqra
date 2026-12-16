import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { integrationEnabled } from "../test-scope";

/**
 * Phase 7B-M3 / M4 against real Postgres (Test branch only, S-05 guard). PHASE_7_PLAN 7B-M3 / M4 acceptance:
 * - two desks issuing one copy at the same instant → one loan; a borrower at limit − 1 issued two books at two desks →
 *   limit respected; return twice → second refused; rules not set → refused; renewals; blocks (L2);
 * - fines: overdue fine on return → LIBRARY charge on the next un-invoiced installment (fine CHARGED); lost copy →
 *   replacement charge = price; waiver before invoicing removes the charge; waiver after invoicing refused; invoice
 *   cancel moves the charge back (never lost, never doubled); staff fines settled with a note, never a fee charge;
 * - RBAC: library.read (Teacher) and non-holders (Accountant) refused at the desk.
 * The school's current session and library rules are switched to this suite's synthetic ones and put back in afterAll.
 */
const enabled = integrationEnabled();

const load = async () => ({
  ...(await import("@/lib/db")),
  ...(await import("@/lib/auth/session")),
  ...(await import("@/lib/format")),
  ...(await import("@/modules/fees/setup.service")),
  ...(await import("@/modules/fees/invoices.service")),
  ...(await import("@/modules/settings/settings.service")),
  ...(await import("@/modules/library/catalogue.service")),
  ...(await import("@/modules/library/desk.service")),
  ...(await import("@/modules/library/fines.service")),
  ...(await import("@/modules/library/library-reports.service")),
  ...(await import("@/modules/library/library-rules")),
});
const m = enabled ? await load() : (null as unknown as Awaited<ReturnType<typeof load>>);
const fx = enabled ? await import("./staff-fixture") : null;

describe.skipIf(!enabled)("Library 7B-M3 desk and 7B-M4 fines (integration)", () => {
  const run = `ld${Date.now().toString(36)}`;
  const tag = Math.random().toString(36).slice(2, 6).toUpperCase().replace(/[^A-Z0-9]/g, "Q");
  const Y = 2100 + Math.floor(Math.random() * 700);
  const d = (s: string) => new Date(`${s}T00:00:00.000Z`);
  type Ctx = NonNullable<Awaited<ReturnType<typeof m.validateSessionToken>>>;
  let librarian: Ctx, librarian2: Ctx, teacher: Ctx, accountant: Ctx;
  let sessionId: string, classId: string, q1: string, q2: string, categoryId: string, bookId: string, employeeId: string;
  const students: string[] = [];
  let today = "";
  let settingBefore: { currentAcademicSessionId: string | null; library: unknown } | null = null; // null = never read
  let libraryCategoryExisted = true;
  let copySeq = 0;

  async function user(suffix: string, roleKey: string) {
    const role = await m.prisma.role.findUniqueOrThrow({ where: { key: roleKey } });
    return m.prisma.user.create({ data: { username: `${run}-${suffix}`, displayName: `Synthetic ${suffix}`, passwordHash: "x", roles: { create: { roleId: role.id } } } });
  }
  const login = async (id: string) => (await m.validateSessionToken((await m.createSession(id, { long: false })).token))!;
  /** New copies of the suite's book with legacy accession numbers `${tag}-G<n>` (price optional). */
  async function newCopies(n: number, price: string | null = null): Promise<string[]> {
    const numbers = Array.from({ length: n }, () => `${tag}-G${++copySeq}`);
    await m.addCopies(librarian, { bookId, accession: "MANUAL", numbers, acquiredOn: null, source: "PURCHASE", price, count: undefined, accessionNos: undefined } as Parameters<typeof m.addCopies>[1]);
    return numbers;
  }
  const S = (i: number) => ({ kind: "STUDENT" as const, borrowerId: students[i] });
  const loanOf = (accessionNo: string) => m.prisma.libraryLoan.findFirstOrThrow({ where: { copy: { accessionNo } }, orderBy: { createdAt: "desc" }, select: { id: true, version: true, dueOn: true, returnedOn: true, renewals: true } });
  /** Moves an open loan into the past so it is `late` days overdue today (issued loanDays before the due date). */
  async function backdate(accessionNo: string, late: number) {
    const due = m.addDays(today, -late);
    await m.prisma.libraryLoan.updateMany({ where: { copy: { accessionNo }, returnedOn: null }, data: { issuedOn: d(m.addDays(due, -14)), dueOn: d(due) } });
  }
  const finesOf = (studentId: string) => m.prisma.libraryFine.findMany({ where: { loan: { studentId } }, orderBy: { createdAt: "asc" }, select: { id: true, kind: true, amount: true, status: true, version: true } });
  const liveCharge = (fineId: string) => m.prisma.studentFeeCharge.findFirst({ where: { source: "LIBRARY", sourceRef: fineId, deletedAt: null }, select: { id: true, installmentId: true, amount: true, invoiceItem: { select: { id: true } } } });

  beforeAll(async () => {
    await (await import("./catalog-setup")).ensureCatalog();
    libraryCategoryExisted = (await m.prisma.feeCategory.count({ where: { code: "LIBRARY" } })) > 0;
    const s = await m.prisma.schoolSetting.findUniqueOrThrow({ where: { id: "default" }, select: { currentAcademicSessionId: true, features: true, timezone: true } });
    settingBefore = { currentAcademicSessionId: s.currentAcademicSessionId, library: (s.features as Record<string, unknown> | null)?.library };
    today = m.todayInTimeZone(s.timezone);
    librarian = await login((await user("lib", "LIBRARIAN")).id);
    librarian2 = await login((await user("lib2", "LIBRARIAN")).id);
    teacher = await login((await user("teach", "TEACHER")).id);
    accountant = await login((await user("acc", "ACCOUNTANT")).id);
    const staffUser = await user("staff", "TEACHER");
    employeeId = await fx!.linkTeachingEmployee(m.prisma, tag, staffUser.id);

    sessionId = (await m.prisma.academicSession.create({ data: { name: `${run}-${Y}`, startDate: d(`${Y}-04-01`), endDate: d(`${Y + 1}-03-31`), status: "ACTIVE" } })).id;
    classId = (await m.prisma.schoolClass.create({ data: { code: `${tag}L6`, name: `${run} six`, nameKey: `${run} six`, numericLevel: 6 } })).id;
    const sectionId = (await m.prisma.section.create({ data: { academicSessionId: sessionId, classId, name: "A", nameKey: "a", code: `${tag}L6-A`, capacity: 40 } })).id;
    for (let n = 0; n < 6; n++) {
      const st = await m.prisma.student.create({
        data: { studentCode: `${tag}-LB-${n}`, admissionNo: `${tag}-LA-${n}`, firstName: "Synthetic", fullName: `Synthetic Reader ${n}`, fullNameNormalized: `synthetic reader ${n}`, dob: d("2090-06-01"), gender: "OTHER", admissionDate: d(`${Y}-04-01`), admittedSessionId: sessionId },
      });
      students.push(st.id);
      await m.prisma.studentEnrollment.create({ data: { studentId: st.id, academicSessionId: sessionId, sectionId, enrolledOn: d(`${Y}-04-01`) } });
    }
    const tui = (await m.createFeeCategory(accountant, { code: `${tag}TUI`, name: `${run} Tuition`, kind: "REGULAR", appliesTo: "ALL" }))!.id;
    q1 = (await m.createFeeInstallment(accountant, { academicSessionId: sessionId, name: "Q1", dueOn: `${Y}-04-10`, sortOrder: 0 }))!.id;
    q2 = (await m.createFeeInstallment(accountant, { academicSessionId: sessionId, name: "Q2", dueOn: `${Y}-10-10`, sortOrder: 1 }))!.id;
    await m.createFeeStructure(accountant, { academicSessionId: sessionId, classId, name: "Six", items: [q1, q2].map((installmentId) => ({ categoryId: tui, installmentId, amount: "1000.00" })) });

    categoryId = (await m.createCategory(librarian, { name: `Desk ${run}` })).id;
    bookId = (await m.createBook(librarian, { title: `Desk Book ${run}`, authors: "Synthetic Author", publisher: null, edition: null, publishedYear: null, isbn: null, language: null, callNo: null, categoryId })).id;
    // The desk lends in the school's CURRENT session: point it at this suite's session (restored in afterAll).
    await m.prisma.schoolSetting.update({ where: { id: "default" }, data: { currentAcademicSessionId: sessionId } });
  }, 300_000);

  afterAll(async () => {
    const { prisma } = m;
    if (!prisma) return;
    // Restore only what beforeAll actually read: a setup that failed earlier must not write defaults over real settings (KI-118 follow-up).
    if (settingBefore) {
      const s = await prisma.schoolSetting.findUnique({ where: { id: "default" }, select: { features: true } });
      const features = { ...((s?.features ?? {}) as Record<string, unknown>) };
      if (settingBefore.library === undefined) delete features.library;
      else features.library = settingBefore.library;
      await prisma.schoolSetting.update({ where: { id: "default" }, data: { currentAcademicSessionId: settingBefore.currentAcademicSessionId, features: features as object } });
    }
    await prisma.feeInvoiceItem.deleteMany({ where: { invoice: { academicSessionId: sessionId } } });
    await prisma.feeInvoice.deleteMany({ where: { academicSessionId: sessionId } });
    await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT set_config('school_erp.allow_library_charge_delete', 'on', true) AS on`;
      await tx.studentFeeCharge.deleteMany({ where: { academicSessionId: sessionId } });
    });
    await prisma.libraryFine.deleteMany({ where: { loan: { academicSessionId: sessionId } } });
    await prisma.libraryLoan.deleteMany({ where: { academicSessionId: sessionId } });
    await prisma.libraryBorrowerBlock.deleteMany({ where: { OR: [{ studentId: { in: students } }, { employeeId }] } });
    await prisma.libraryCopy.deleteMany({ where: { bookId } });
    await prisma.libraryBook.deleteMany({ where: { id: bookId } });
    await prisma.libraryCategory.deleteMany({ where: { id: categoryId } });
    await prisma.feeStructure.deleteMany({ where: { academicSessionId: sessionId } });
    await prisma.feeInstallment.deleteMany({ where: { academicSessionId: sessionId } });
    await prisma.feeCategory.deleteMany({ where: { code: { startsWith: tag } } });
    if (!libraryCategoryExisted && (await prisma.studentFeeCharge.count({ where: { category: { code: "LIBRARY" } } })) === 0 && (await prisma.feeInvoiceItem.count({ where: { category: { code: "LIBRARY" } } })) === 0) {
      await prisma.feeCategory.deleteMany({ where: { code: "LIBRARY" } });
    }
    await prisma.studentEnrollment.deleteMany({ where: { academicSessionId: sessionId } });
    await prisma.student.deleteMany({ where: { id: { in: students } } });
    await prisma.section.deleteMany({ where: { academicSessionId: sessionId } });
    await prisma.schoolClass.deleteMany({ where: { id: classId } });
    await prisma.academicSession.deleteMany({ where: { id: sessionId } });
    if (fx) await fx.removeStaffFixtures(prisma, tag);
    await prisma.user.deleteMany({ where: { username: { startsWith: run } } });
    await prisma.$disconnect();
  }, 300_000);

  it("RBAC: library.read (Teacher) and non-holders (Accountant) are refused at the desk; no rules yet → issue refused", async () => {
    await expect(m.searchBorrowers(teacher, "Synthetic")).rejects.toMatchObject({ name: "ForbiddenError" });
    await expect(m.getBorrower(accountant, S(0))).rejects.toMatchObject({ name: "ForbiddenError" });
    await expect(m.issueCopies(teacher, { ...S(0), accessionNos: ["X"] })).rejects.toMatchObject({ name: "ForbiddenError" });
    const [a] = await newCopies(1);
    await m.updateLibrarySettings(librarian, { loanRules: { STUDENT: null, EMPLOYEE: null }, fines: { perDay: "0.00", graceDays: 0, cap: null, staffFines: false } });
    await expect(m.issueCopies(librarian, { ...S(0), accessionNos: [a] })).rejects.toThrow(/loan rules/);
    await m.updateLibrarySettings(librarian, { loanRules: { STUDENT: { maxOpen: 2, loanDays: 14, renewals: 1 }, EMPLOYEE: { maxOpen: 5, loanDays: 30, renewals: 2 } }, fines: { perDay: "2.00", graceDays: 1, cap: "50.00", staffFines: false } });
    const found = await m.searchBorrowers(librarian, `${tag}-LB-0`);
    expect(found.students.map((x) => x.id)).toEqual([students[0]]);
  });

  it("two desks issuing the same copy at the same instant → exactly one loan", async () => {
    const [a] = await newCopies(1);
    const results = await Promise.allSettled([m.issueCopies(librarian, { ...S(1), accessionNos: [a] }), m.issueCopies(librarian2, { ...S(2), accessionNos: [a] })]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(results.find((r) => r.status === "rejected")).toMatchObject({ reason: { name: "ConflictError" } });
    expect(await m.prisma.libraryLoan.count({ where: { copy: { accessionNo: a }, returnedOn: null } })).toBe(1);
    expect((await m.prisma.libraryCopy.findUniqueOrThrow({ where: { accessionNo: a }, select: { status: true } })).status).toBe("ISSUED");
    await m.returnCopy(librarian, { accessionNo: a, condition: "OK", charge: null });
  });

  it("a borrower at limit − 1 issued two books at two desks → the limit holds", async () => {
    const [a, b, c] = await newCopies(3);
    await m.issueCopies(librarian, { ...S(3), accessionNos: [a] }); // 1 of 2
    const results = await Promise.allSettled([m.issueCopies(librarian, { ...S(3), accessionNos: [b] }), m.issueCopies(librarian2, { ...S(3), accessionNos: [c] })]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(await m.prisma.libraryLoan.count({ where: { studentId: students[3], returnedOn: null } })).toBe(2);
    for (const acc of [a, b, c]) await m.returnCopy(librarian, { accessionNo: acc, condition: "OK", charge: null }).catch(() => undefined);
  });

  it("return twice → the second is refused; an unknown number is not found; a withdrawn copy can't be issued", async () => {
    const [a, w] = await newCopies(2);
    await m.issueCopies(librarian, { ...S(0), accessionNos: [a] });
    await m.returnCopy(librarian, { accessionNo: a, condition: "OK", charge: null });
    await expect(m.returnCopy(librarian, { accessionNo: a, condition: "OK", charge: null })).rejects.toMatchObject({ name: "ConflictError" });
    await expect(m.returnCopy(librarian, { accessionNo: `${tag}-NOPE`, condition: "OK", charge: null })).rejects.toMatchObject({ name: "NotFoundError" });
    const copy = await m.prisma.libraryCopy.findUniqueOrThrow({ where: { accessionNo: w }, select: { id: true, version: true } });
    await m.setCopyStatus(librarian, { id: copy.id, version: copy.version, status: "WITHDRAWN", reason: "Torn" });
    await expect(m.issueCopies(librarian, { ...S(0), accessionNos: [w] })).rejects.toThrow(/withdrawn/);
  });

  it("renewal: once (rule), not when overdue; the new due date counts from today", async () => {
    const [a, b] = await newCopies(2);
    await m.issueCopies(librarian, { ...S(4), accessionNos: [a, b] });
    const l = await loanOf(a);
    const r = await m.renewLoan(librarian, { loanId: l.id, version: l.version });
    expect(r.dueOn).toBe(m.addDays(today, 14));
    const l2 = await loanOf(a);
    await expect(m.renewLoan(librarian, { loanId: l2.id, version: l2.version })).rejects.toThrow(/most times/);
    await backdate(b, 3);
    const lb = await loanOf(b);
    await expect(m.renewLoan(librarian, { loanId: lb.id, version: lb.version })).rejects.toThrow(/overdue/);
    await expect(m.renewLoan(librarian, { loanId: l2.id, version: 1 })).rejects.toMatchObject({ name: "ConflictError" }); // stale
  });

  it("overdue return → fine (grace, per day) posted as a LIBRARY charge on the first un-invoiced installment; fine CHARGED", async () => {
    // From the previous test: student 4 still has `b`, 3 days late → (3 − 1 grace) × 2.00 = 4.00.
    const b = `${tag}-G${copySeq}`;
    const res = await m.returnCopy(librarian, { accessionNo: b, condition: "OK", charge: null });
    expect(res.fines).toEqual([{ kind: "OVERDUE", amount: "4.00", status: "CHARGED" }]);
    const [fine] = await finesOf(students[4]);
    expect(fine).toMatchObject({ kind: "OVERDUE", status: "CHARGED" });
    const charge = await liveCharge(fine.id);
    expect(charge).toMatchObject({ installmentId: q1, invoiceItem: null });
    expect(charge!.amount.toFixed(2)).toBe("4.00");
    // Waiver before invoicing: removes the charge; the fine becomes WAIVED (reason kept, not audited).
    await m.waiveFine(librarian, { fineId: fine.id, version: fine.version, reason: "First time" });
    expect(await liveCharge(fine.id)).toBeNull();
    expect((await finesOf(students[4]))[0].status).toBe("WAIVED");
    await expect(m.waiveFine(librarian, { fineId: fine.id, version: fine.version + 1, reason: "Again" })).rejects.toMatchObject({ name: "ConflictError" });
  });

  it("lost book → copy LOST, replacement charge = the copy's price; invoiced → waiver refused; invoice cancel moves the charge back", async () => {
    const [a] = await newCopies(1, "250.00");
    await m.issueCopies(librarian, { ...S(5), accessionNos: [a] });
    const res = await m.returnCopy(librarian, { accessionNo: a, condition: "LOST", charge: null });
    expect(res.fines).toEqual([{ kind: "LOST", amount: "250.00", status: "CHARGED" }]);
    expect((await m.prisma.libraryCopy.findUniqueOrThrow({ where: { accessionNo: a }, select: { status: true } })).status).toBe("LOST");
    const [fine] = await finesOf(students[5]);
    expect((await liveCharge(fine.id))?.installmentId).toBe(q1);
    // Invoice Q1: the library charge is billed with tuition.
    await m.issueInvoices(accountant, { academicSessionId: sessionId, classId, installmentId: q1 });
    expect((await liveCharge(fine.id))?.invoiceItem).not.toBeNull();
    await expect(m.waiveFine(librarian, { fineId: fine.id, version: fine.version, reason: "Found it" })).rejects.toThrow(/already on a fee invoice/);
    // Cancel the invoice: the charge is re-created (Q1 is un-invoiced again) — one live charge, fine still CHARGED.
    const inv = await m.prisma.feeInvoice.findFirstOrThrow({ where: { studentId: students[5], installmentId: q1, deletedAt: null }, select: { id: true, version: true } });
    await m.cancelInvoice(accountant, { id: inv.id, version: inv.version, reason: "Synthetic cancel for the library test" });
    const after = await liveCharge(fine.id);
    expect(after).toMatchObject({ installmentId: q1, invoiceItem: null });
    expect(await m.prisma.studentFeeCharge.count({ where: { source: "LIBRARY", sourceRef: fine.id, deletedAt: null } })).toBe(1);
    expect((await finesOf(students[5]))[0].status).toBe("CHARGED");
    // Nothing needs posting: the register's "attention" view doesn't list it.
    const attention = await m.listFines(librarian, { status: "ATTENTION", page: 1 });
    expect(attention.rows.find((r) => r.id === fine.id)).toBeUndefined();
    // Now (un-invoiced again) the waiver is allowed.
    const f = (await finesOf(students[5]))[0];
    await m.waiveFine(librarian, { fineId: f.id, version: f.version, reason: "Book found later" });
    expect(await liveCharge(f.id)).toBeNull();
  });

  it("staff: no late fine while staffFines is off; a damaged book is recorded OPEN and settled with a note — never a fee charge", async () => {
    const E = { kind: "EMPLOYEE" as const, borrowerId: employeeId };
    const [a, b] = await newCopies(2, "120.00");
    await m.issueCopies(librarian, { ...E, accessionNos: [a, b] });
    await backdate(a, 10);
    expect((await m.returnCopy(librarian, { accessionNo: a, condition: "OK", charge: null })).fines).toEqual([]);
    const res = await m.returnCopy(librarian, { accessionNo: b, condition: "DAMAGED", charge: "80" });
    expect(res.fines).toEqual([{ kind: "DAMAGED", amount: "80.00", status: "OPEN" }]);
    const fine = await m.prisma.libraryFine.findFirstOrThrow({ where: { loan: { employeeId } }, select: { id: true, version: true } });
    await expect(m.postFine(librarian, { fineId: fine.id, version: fine.version })).rejects.toThrow(/settled at the desk/);
    await m.settleFine(librarian, { fineId: fine.id, version: fine.version, note: "Paid in cash" });
    expect(await m.prisma.libraryFine.findUniqueOrThrow({ where: { id: fine.id }, select: { status: true, settledNote: true } })).toEqual({ status: "SETTLED", settledNote: "Paid in cash" });
    expect(await m.prisma.studentFeeCharge.count({ where: { source: "LIBRARY", sourceRef: fine.id } })).toBe(0);
  });

  it("blocks (L2): a blocked borrower can't borrow or renew; lifting restores; one active block per borrower", async () => {
    const [a, b] = await newCopies(2);
    await m.issueCopies(librarian, { ...S(0), accessionNos: [a] });
    await m.blockBorrower(librarian, { ...S(0), reason: "Repeatedly late" });
    await expect(m.blockBorrower(librarian, { ...S(0), reason: "Again" })).rejects.toThrow(/already blocked/);
    await expect(m.issueCopies(librarian, { ...S(0), accessionNos: [b] })).rejects.toThrow(/blocked/);
    const l = await loanOf(a);
    await expect(m.renewLoan(librarian, { loanId: l.id, version: l.version })).rejects.toThrow(/blocked/);
    const panel = await m.getBorrower(librarian, S(0));
    expect(panel.block?.reason).toBe("Repeatedly late");
    await m.liftBlock(librarian, { blockId: panel.block!.id, version: panel.block!.version, reason: "Spoke to parent" });
    await m.issueCopies(librarian, { ...S(0), accessionNos: [b] });
    for (const acc of [a, b]) await m.returnCopy(librarian, { accessionNo: acc, condition: "OK", charge: null });
  });

  it("overdue list and borrower panel: names for desk holders; the TC clearance read counts open loans and fines", async () => {
    const [a] = await newCopies(1);
    await m.issueCopies(librarian, { ...S(2), accessionNos: [a] });
    await backdate(a, 5);
    const overdue = await m.listOverdue(librarian, 1);
    expect(overdue.rows.find((r) => r.accessionNo === a)).toMatchObject({ daysLate: 5, borrower: { name: "Synthetic Reader 2" } });
    const panel = await m.getBorrower(librarian, S(2));
    expect(panel.loans[0]).toMatchObject({ accessionNo: a, daysLate: 5, fineSoFar: "8.00", canRenew: false });
    expect(await m.openLoansOfStudentTx(m.prisma, students[2])).toMatchObject({ openLoans: 1 });
    // Reports (7B-M5): named reports for desk holders only; the accession register for any library reader.
    const rep = await m.viewLibraryReport(librarian, { report: "overdue", from: null, to: null });
    expect(rep.rows.some((r) => r.includes(a) && r.includes("Synthetic Reader 2"))).toBe(true);
    await expect(m.viewLibraryReport(teacher, { report: "overdue", from: null, to: null })).rejects.toMatchObject({ name: "ForbiddenError" });
    const acc = await m.viewLibraryReport(teacher, { report: "accession", from: null, to: null });
    expect(acc.header[0]).toBe("Accession no.");
    // CSV needs export.run as well: the Librarian role doesn't hold it (grants unchanged); School Admin (library.read +
    // export.run) can download the accession register but not the named issue register.
    await expect(m.exportLibraryReport(librarian, { report: "accession", from: null, to: null })).rejects.toMatchObject({ name: "ForbiddenError" });
    const admin = await login((await user("adm", "SCHOOL_ADMIN")).id);
    expect((await m.exportLibraryReport(admin, { report: "accession", from: null, to: null })).csv).toContain(a);
    await expect(m.exportLibraryReport(admin, { report: "issues", from: today, to: today })).rejects.toMatchObject({ name: "ForbiddenError" });
    await m.returnCopy(librarian, { accessionNo: a, condition: "OK", charge: null });
    const audit = await m.prisma.auditLog.findMany({ where: { action: { in: ["library.loan.issue", "library.loan.return", "fee_charge.library_post"] }, at: { gte: new Date(Date.now() - 3_600_000) } }, select: { action: true }, take: 500 });
    expect(new Set(audit.map((x) => x.action))).toEqual(new Set(["library.loan.issue", "library.loan.return", "fee_charge.library_post"]));
  });
  it("review M-1 / M-3: a fine whose invoice is cancelled with no installment left to move to is listed to post again and counted in TC clearance", async () => {
    const [a] = await newCopies(1);
    await m.issueCopies(librarian, { ...S(1), accessionNos: [a] });
    await backdate(a, 3);
    expect((await m.returnCopy(librarian, { accessionNo: a, condition: "OK", charge: null })).fines).toEqual([{ kind: "OVERDUE", amount: "4.00", status: "CHARGED" }]);
    const [fine] = await finesOf(students[1]);
    const where = (await liveCharge(fine.id))!.installmentId; // Q1 is invoiced for this student by now → Q2
    expect(where).toBe(q2);
    await m.issueInvoices(accountant, { academicSessionId: sessionId, classId, installmentId: q2 });
    // The student leaves before Q2 falls due: after the cancel, no installment is billable and un-invoiced any more.
    await m.prisma.studentEnrollment.updateMany({ where: { studentId: students[1], academicSessionId: sessionId }, data: { status: "LEFT", leftOn: d(`${Y}-05-01`) } });
    const inv = await m.prisma.feeInvoice.findFirstOrThrow({ where: { studentId: students[1], installmentId: q2, deletedAt: null }, select: { id: true, version: true } });
    await m.cancelInvoice(accountant, { id: inv.id, version: inv.version, reason: "Synthetic cancel for the library orphan test" });
    expect(await liveCharge(fine.id)).toBeNull();
    expect((await finesOf(students[1]))[0].status).toBe("CHARGED");
    const attention = await m.listFines(librarian, { status: "ATTENTION", page: 1 });
    expect(attention.rows.find((r) => r.id === fine.id)).toMatchObject({ needsPosting: true, canWaive: true });
    expect(await m.openLoansOfStudentTx(m.prisma, students[1])).toMatchObject({ openFines: 1, openFineAmount: "4.00" });
    const f = (await finesOf(students[1]))[0];
    await expect(m.postFine(librarian, { fineId: f.id, version: f.version })).rejects.toThrow(/no un-invoiced fee installment/);
  });
  it("review M-2 / L-3: a desk-only user can't charge less than a lost copy's price; a fine already on fees isn't posted twice", async () => {
    // A synthetic role holding only library.issue (ALL) — the desk without library.manage. Removed with its users.
    const perm = await m.prisma.permission.findUniqueOrThrow({ where: { key: "library.issue" }, select: { id: true } });
    const role = await m.prisma.role.create({ data: { key: `${run.toUpperCase()}_DESK`, name: `Desk only ${run}`, permissions: { create: { permissionId: perm.id, scope: "ALL" } } } });
    const deskUser = await m.prisma.user.create({ data: { username: `${run}-desk`, displayName: "Synthetic desk", passwordHash: "x", roles: { create: { roleId: role.id } } } });
    const desk = await login(deskUser.id);
    try {
      // Q1 and Q2 are invoiced for the class by now: a fresh Q3 gives the charge an un-invoiced installment.
      const q3 = (await m.createFeeInstallment(accountant, { academicSessionId: sessionId, name: "Q3", dueOn: `${Y + 1}-01-10`, sortOrder: 2 }))!.id;
      const [a] = await newCopies(1, "300.00");
      await m.issueCopies(desk, { ...S(3), accessionNos: [a] });
      await expect(m.returnCopy(desk, { accessionNo: a, condition: "LOST", charge: "0" })).rejects.toMatchObject({ name: "ValidationError" });
      await expect(m.returnCopy(desk, { accessionNo: a, condition: "LOST", charge: "100" })).rejects.toThrow(/recorded price/);
      expect(await m.prisma.libraryLoan.count({ where: { copy: { accessionNo: a }, returnedOn: null } })).toBe(1); // nothing written
      const res = await m.returnCopy(desk, { accessionNo: a, condition: "LOST", charge: null });
      expect(res.fines).toEqual([{ kind: "LOST", amount: "300.00", status: "CHARGED" }]);
      const audit = await m.prisma.auditLog.findFirstOrThrow({ where: { action: "library.loan.lost", actorId: deskUser.id }, select: { after: true } });
      expect(audit.after).toMatchObject({ copyPrice: "300.00", enteredCharge: null });
      const f = (await finesOf(students[3])).find((x) => x.kind === "LOST")!;
      expect((await liveCharge(f.id))?.installmentId).toBe(q3);
      await expect(m.postFine(desk, { fineId: f.id, version: f.version })).rejects.toThrow(/already on the student's fees/);
      expect(await m.prisma.auditLog.count({ where: { action: "library.fine.post", entityId: f.id } })).toBe(0);
    } finally {
      await m.prisma.userRole.deleteMany({ where: { userId: deskUser.id } });
      await m.prisma.role.delete({ where: { id: role.id } });
    }
  });
});
