import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { integrationEnabled } from "../test-scope";

/**
 * Phase 7B-M1 database guarantees (migration 20261210000100, revision 3) against real Postgres (Test branch only, S-05
 * guard). Rows are written with Prisma directly, NOT through services: the point is what the DATABASE refuses even if a
 * service is wrong. Covers the fine lifecycle trigger (library_fine_guard), the LIBRARY charge triggers
 * (library_fee_charge_insert_guard / _update_guard / _delete_guard), the one-live-charge-per-fine partial unique, fine <-> fee
 * reconciliation through a real invoice issue and cancel (fees services), waiver-after-invoicing through invoice history,
 * the physical-delete and TRUNCATE guards (LIBRARY charges are soft-deleted only; MANUAL / TRANSPORT unaffected),
 * races between SEPARATE concurrent transactions (one holds its locks open while the other must wait, then fail or
 * succeed correctly), and every library CHECK, partial unique and foreign key.
 * No payments are recorded: receipts are append-only and could never be removed from Test (KI-118). Whether a charged
 * fine is paid is read from its invoice. Synthetic data; everything removed in afterAll.
 */
const enabled = integrationEnabled();

const load = async () => ({
  ...(await import("@/lib/db")),
  ...(await import("@/lib/auth/session")),
  ...(await import("@/modules/fees/setup.service")),
  ...(await import("@/modules/fees/invoices.service")),
  ...(await import("@/modules/settings/settings.service")),
});
const m = enabled ? await load() : (null as unknown as Awaited<ReturnType<typeof load>>);
const fx = enabled ? await import("./staff-fixture") : null;

/** The database's refusal text (trigger RAISE message or constraint name), however the driver wraps it. */
async function refusal(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    const meta = (e as { meta?: unknown }).meta;
    const cause = (e as { cause?: unknown }).cause;
    return `${String(e)} ${JSON.stringify(meta ?? {})} ${cause ? String(cause) : ""}`;
  }
  throw new Error("expected the database to refuse this write");
}

describe.skipIf(!enabled)("Library 7B-M1 database guards (integration)", () => {
  const run = `lg${Date.now().toString(36)}`;
  const tag = Math.random().toString(36).slice(2, 6).toUpperCase().replace(/[^A-Z0-9]/g, "Q");
  const Y = 2100 + Math.floor(Math.random() * 700);
  const d = (s: string) => new Date(`${s}T00:00:00.000Z`);
  type Ctx = NonNullable<Awaited<ReturnType<typeof m.validateSessionToken>>>;
  let accountant: Ctx;
  let sessionId: string, priorId: string, classId: string, sectionId: string, cat: string, q1: string;
  let studentA: string, studentB: string, employeeId: string, waiverUserId: string;
  let libCategory: string, bookId: string;
  const copies: string[] = [];
  let loanA: string, loanB: string, loanStaff: string;
  let formatsBefore: { feeReceipt: string | null; feeInvoice: string | null } = { feeReceipt: null, feeInvoice: null };

  async function user(suffix: string, roleKey: string) {
    const role = await m.prisma.role.findUniqueOrThrow({ where: { key: roleKey } });
    return m.prisma.user.create({ data: { username: `${run}-${suffix}`, displayName: `Synthetic ${suffix}`, passwordHash: "x", roles: { create: { roleId: role.id } } } });
  }
  const login = async (id: string) => (await m.validateSessionToken((await m.createSession(id, { long: false })).token))!;
  const fine = (loanId: string, kind: "OVERDUE" | "LOST" | "DAMAGED", amount = "25.00") => m.prisma.libraryFine.create({ data: { loanId, kind, amount }, select: { id: true } });
  const charge = (studentId: string, sourceRef: string | null, amount = "25.00", source: "LIBRARY" | "MANUAL" = "LIBRARY") =>
    m.prisma.studentFeeCharge.create({ data: { studentId, academicSessionId: sessionId, installmentId: q1, categoryId: cat, amount, source, sourceRef, note: "Library fine (synthetic)" }, select: { id: true } });
  const liveLibraryCharges = (fineId: string) => m.prisma.studentFeeCharge.findMany({ where: { source: "LIBRARY", sourceRef: fineId, deletedAt: null }, select: { id: true, amount: true, studentId: true, invoiceItem: { select: { amount: true, invoice: { select: { status: true } } } } } });
  const setStatus = (id: string, data: Record<string, unknown>) => m.prisma.libraryFine.update({ where: { id }, data });
  type Tx = Parameters<Parameters<typeof m.prisma.$transaction>[0]>[0];
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  /** Runs `first` in a transaction that stays open (holding its locks) until `release()`; resolves once `first` ran. */
  async function hold(first: (tx: Tx) => Promise<unknown>) {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let ready!: () => void;
    let failed!: (e: unknown) => void;
    const started = new Promise<void>((r, j) => ((ready = r), (failed = j)));
    const done = m.prisma.$transaction(
      async (tx) => {
        await first(tx);
        ready();
        await gate;
      },
      { timeout: 30_000, maxWait: 10_000 },
    );
    done.catch(failed);
    await started;
    return { release, done };
  }
  /** Still pending after `ms` = waiting on a lock held by the other transaction. */
  const blocked = async (p: Promise<unknown>, ms = 1_000) => Promise.race([p.then(() => false), sleep(ms).then(() => true)]);
  /** A fresh OPEN fine on its own (returned) loan to student B. */
  let extra = 100;
  async function freshFine(amount = "12.00") {
    const c = await copy(extra++);
    const l = await loan(c, { studentId: studentB }, { returnedOn: d(`${Y}-06-20`) });
    return fine(l.id, "OVERDUE", amount);
  }
  const copy = async (n: number) => (await m.prisma.libraryCopy.create({ data: { bookId, accessionNo: `${tag}-G${n}` }, select: { id: true } })).id;
  const loan = (copyId: string, who: { studentId?: string; employeeId?: string }, extra: Record<string, unknown> = {}) =>
    m.prisma.libraryLoan.create({
      data: { copyId, borrowerKind: who.studentId ? "STUDENT" : "EMPLOYEE", studentId: who.studentId ?? null, employeeId: who.employeeId ?? null, academicSessionId: sessionId, issuedOn: d(`${Y}-06-01`), dueOn: d(`${Y}-06-15`), ...extra },
      select: { id: true },
    });

  beforeAll(async () => {
    await (await import("./catalog-setup")).ensureCatalog();
    accountant = await login((await user("acc", "ACCOUNTANT")).id);
    formatsBefore = await m.getFeeNumberFormats(accountant);
    await m.updateFeeNumberFormats(await login((await user("fmt", "SCHOOL_ADMIN")).id), { feeReceipt: `R${tag}/{SEQ:5}`, feeInvoice: `I${tag}/{SEQ:5}` });
    waiverUserId = (await user("waiver", "LIBRARIAN")).id;
    employeeId = await fx!.linkTeachingEmployee(m.prisma, tag, (await user("staff", "TEACHER")).id);
    sessionId = (await m.prisma.academicSession.create({ data: { name: `${run}-${Y}`, startDate: d(`${Y}-04-01`), endDate: d(`${Y + 1}-03-31`), status: "ACTIVE" } })).id;
    priorId = (await m.prisma.academicSession.create({ data: { name: `${run}-${Y - 1}`, startDate: d(`${Y - 1}-04-01`), endDate: d(`${Y}-03-31`), status: "CLOSED" } })).id;
    classId = (await m.prisma.schoolClass.create({ data: { code: `${tag}C7`, name: `${run} seven`, nameKey: `${run} seven`, numericLevel: 7 } })).id;
    sectionId = (await m.prisma.section.create({ data: { academicSessionId: sessionId, classId, name: "A", nameKey: "a", code: `${tag}C7-A`, capacity: 40 } })).id;
    const ids: string[] = [];
    for (const n of [0, 1]) {
      const s = await m.prisma.student.create({
        data: { studentCode: `${tag}-LG-${n}`, admissionNo: `${tag}-LA-${n}`, firstName: "Synthetic", fullName: `Synthetic Reader ${n}`, fullNameNormalized: `synthetic reader ${n}`, dob: d("2090-06-01"), gender: "OTHER", admissionDate: d(`${Y}-04-01`), admittedSessionId: priorId },
      });
      ids.push(s.id);
      await m.prisma.studentEnrollment.create({ data: { studentId: s.id, academicSessionId: sessionId, sectionId, enrolledOn: d(`${Y}-04-01`) } });
    }
    [studentA, studentB] = ids as [string, string];
    cat = (await m.createFeeCategory(accountant, { code: `${tag}TUI`, name: `${run} Tuition`, kind: "REGULAR", appliesTo: "ALL" }))!.id;
    q1 = (await m.createFeeInstallment(accountant, { academicSessionId: sessionId, name: "Q1", dueOn: `${Y}-10-10`, sortOrder: 0 }))!.id;
    await m.createFeeStructure(accountant, { academicSessionId: sessionId, classId, name: "Seven", items: [{ categoryId: cat, installmentId: q1, amount: "1000.00" }] });
    libCategory = (await m.prisma.libraryCategory.create({ data: { name: `${run} Fiction`, nameKey: `${run} fiction` }, select: { id: true } })).id;
    bookId = (await m.prisma.libraryBook.create({ data: { title: `${run} Synthetic Title`, titleKey: `${run} synthetic title`, authors: "Synthetic Author", categoryId: libCategory }, select: { id: true } })).id;
    for (let n = 0; n < 6; n++) copies.push(await copy(n));
    loanA = (await loan(copies[0]!, { studentId: studentA })).id;
    loanB = (await loan(copies[1]!, { studentId: studentB })).id;
    loanStaff = (await loan(copies[2]!, { employeeId })).id;
  }, 300_000);

  afterAll(async () => {
    const { prisma } = m;
    if (!prisma) return;
    await prisma.feeInvoiceItem.deleteMany({ where: { invoice: { academicSessionId: sessionId } } });
    await prisma.feeInvoice.deleteMany({ where: { academicSessionId: sessionId } });
    // LIBRARY charges are never physically deleted except with the transaction-local maintenance switch (test clean-up only).
    await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT set_config('school_erp.allow_library_charge_delete', 'on', true) AS on`;
      await tx.studentFeeCharge.deleteMany({ where: { academicSessionId: sessionId } });
    });
    await prisma.libraryFine.deleteMany({ where: { loan: { academicSessionId: sessionId } } });
    await prisma.libraryLoan.deleteMany({ where: { academicSessionId: sessionId } });
    await prisma.libraryBorrowerBlock.deleteMany({ where: { OR: [{ studentId: { in: [studentA, studentB].filter(Boolean) } }, { employeeId: employeeId ?? "-" }] } });
    await prisma.libraryCopy.deleteMany({ where: { accessionNo: { startsWith: `${tag}-G` } } });
    await prisma.libraryBook.deleteMany({ where: { categoryId: libCategory } });
    await prisma.libraryCategory.deleteMany({ where: { nameKey: { startsWith: run } } });
    await prisma.feeStructure.deleteMany({ where: { academicSessionId: sessionId } });
    await prisma.feeInstallment.deleteMany({ where: { academicSessionId: sessionId } });
    await prisma.feeCategory.deleteMany({ where: { code: { startsWith: tag } } });
    await prisma.studentEnrollment.deleteMany({ where: { academicSessionId: sessionId } });
    await prisma.student.deleteMany({ where: { id: { in: [studentA, studentB].filter(Boolean) } } });
    await prisma.section.deleteMany({ where: { academicSessionId: sessionId } });
    await prisma.schoolClass.deleteMany({ where: { id: classId } });
    await prisma.academicSession.deleteMany({ where: { id: { in: [sessionId, priorId].filter(Boolean) } } });
    const s = await prisma.schoolSetting.findUnique({ where: { id: "default" }, select: { idFormats: true } });
    if (s) {
      const f = { ...((s.idFormats ?? {}) as Record<string, unknown>) };
      for (const k of ["feeReceipt", "feeInvoice"] as const) {
        if (formatsBefore[k]) f[k] = formatsBefore[k];
        else delete f[k];
      }
      await prisma.schoolSetting.update({ where: { id: "default" }, data: { idFormats: f as object } });
    }
    if (fx) await fx.removeStaffFixtures(prisma, tag);
    await prisma.user.deleteMany({ where: { username: { startsWith: run } } });
    await prisma.$disconnect();
  }, 300_000);

  it("student fine: OPEN -> CHARGED keeps one live LIBRARY charge; reconciles with the invoice; survives an invoice cancel", async () => {
    const f = await fine(loanA, "OVERDUE");
    // CHARGED needs exactly one live LIBRARY charge for this fine.
    expect(await refusal(setStatus(f.id, { status: "CHARGED" }))).toMatch(/CHARGED needs a student loan and exactly one live LIBRARY fee charge/);
    const c1 = await charge(studentA, f.id);
    await setStatus(f.id, { status: "CHARGED" });
    // A second live charge for the same fine: refused by the partial unique.
    expect(await refusal(charge(studentA, f.id))).toMatch(/student_fee_charge_library_fine_key|Unique constraint/);
    // CHARGED is not reversible to OPEN, and a student fine is never SETTLED at the desk (O12: no second cash point).
    expect(await refusal(setStatus(f.id, { status: "OPEN" }))).toMatch(/CHARGED -> OPEN is not allowed/);
    expect(await refusal(setStatus(f.id, { status: "SETTLED", settledNote: "cash" }))).toMatch(/CHARGED -> SETTLED is not allowed/);
    // The amount is fixed once charged.
    expect(await refusal(setStatus(f.id, { amount: "30.00" }))).toMatch(/amount can change only while the fine is OPEN/);

    // Reconciliation through a real invoice: the invoice line carries the charge, same amount, same student.
    await m.issueInvoices(accountant, { academicSessionId: sessionId, classId, installmentId: q1 });
    let live = await liveLibraryCharges(f.id);
    expect(live).toHaveLength(1);
    expect(live[0]!.id).toBe(c1.id);
    expect(live[0]!.studentId).toBe(studentA);
    expect(live[0]!.amount.toFixed(2)).toBe("25.00");
    expect(live[0]!.invoiceItem!.amount.toFixed(2)).toBe("25.00");
    expect(live[0]!.invoiceItem!.invoice.status).toBe("ISSUED");
    // Waiving while a live charge remains is refused (the service must remove the charge first, and can't once invoiced).
    expect(await refusal(setStatus(f.id, { status: "WAIVED", waivedAt: new Date(), waiveReason: "x" }))).toMatch(/remove the live LIBRARY fee charge before waiving/);
    // Bypassing the service: soft-delete the INVOICED charge directly. The waiver is still refused, because the charge
    // (now soft-deleted) sits on an invoice that is not cancelled. Then un-delete it (re-checked: fine CHARGED, same amount).
    await m.prisma.studentFeeCharge.update({ where: { id: c1.id }, data: { deletedAt: new Date() } });
    expect(await refusal(setStatus(f.id, { status: "WAIVED", waivedAt: new Date(), waiveReason: "x" }))).toMatch(/a fine on an invoice that is not cancelled is never waived/);
    await m.prisma.studentFeeCharge.update({ where: { id: c1.id }, data: { deletedAt: null } });

    // Invoice cancel re-creates the charge with the SAME source_ref: the link follows; the old charge stays as history.
    const inv = await m.prisma.feeInvoice.findFirstOrThrow({ where: { studentId: studentA, academicSessionId: sessionId, deletedAt: null }, select: { id: true, version: true } });
    await m.cancelInvoice(accountant, { id: inv.id, version: inv.version, reason: "Synthetic cancel" });
    live = await liveLibraryCharges(f.id);
    expect(live).toHaveLength(1);
    expect(live[0]!.id).not.toBe(c1.id);
    expect(live[0]!.amount.toFixed(2)).toBe("25.00");
    expect(live[0]!.invoiceItem).toBeNull();
    const history = await m.prisma.studentFeeCharge.findMany({ where: { source: "LIBRARY", sourceRef: f.id }, select: { id: true, deletedAt: true } });
    expect(history).toHaveLength(2);
    expect(history.find((h) => h.id === c1.id)!.deletedAt).not.toBeNull();
    expect((await m.prisma.libraryFine.findUniqueOrThrow({ where: { id: f.id }, select: { status: true } })).status).toBe("CHARGED");

    // The old charge is still identifiable through its CANCELLED invoice line; that one does not block a waiver.
    const oldLine = await m.prisma.feeInvoiceItem.findUniqueOrThrow({ where: { chargeId: c1.id }, select: { invoice: { select: { status: true } } } });
    expect(oldLine.invoice.status).toBe("CANCELLED");
    // A fine with charge history is never deleted.
    expect(await refusal(m.prisma.libraryFine.delete({ where: { id: f.id } }))).toMatch(/a fine with fee charges \(live or history\) is never deleted/);
    // Waiver before invoicing: remove (soft-delete) the live charge, then WAIVED is accepted; WAIVED is final.
    await m.prisma.studentFeeCharge.update({ where: { id: live[0]!.id }, data: { deletedAt: new Date(), version: { increment: 1 } } });
    await setStatus(f.id, { status: "WAIVED", waivedAt: new Date(), waiveReason: "Synthetic waiver", waivedById: waiverUserId });
    expect(await refusal(setStatus(f.id, { status: "CHARGED" }))).toMatch(/WAIVED -> CHARGED is not allowed/);
    expect(await refusal(setStatus(f.id, { waiveReason: "rewritten" }))).toMatch(/a WAIVED fine is final/);
    // And no new LIBRARY charge can point at a waived fine.
    expect(await refusal(charge(studentA, f.id))).toMatch(/a LIBRARY charge must match an open or charged fine/);
  }, 120_000);

  it("refuses invalid LIBRARY charge links: unknown fine, other student, other amount, no ref, staff fine; MANUAL rows unaffected", async () => {
    const f = await fine(loanB, "DAMAGED", "40.00");
    const staffFine = await fine(loanStaff, "OVERDUE", "10.00");
    const wrong = /a LIBRARY charge must match an open or charged fine of the same student and amount/;
    expect(await refusal(charge(studentB, "no-such-fine"))).toMatch(wrong);
    expect(await refusal(charge(studentA, f.id, "40.00"))).toMatch(wrong); // another student's fine
    expect(await refusal(charge(studentB, f.id, "39.99"))).toMatch(wrong); // amount differs
    expect(await refusal(charge(studentB, null, "40.00"))).toMatch(wrong); // no source_ref
    expect(await refusal(charge(studentB, staffFine.id, "10.00"))).toMatch(wrong); // a staff fine never goes to fees
    // Source transitions: MANUAL -> LIBRARY and LIBRARY -> MANUAL are both refused, even with a valid fine reference.
    const sourceChange = /a charge never changes to or from source LIBRARY/;
    const frozen = /a LIBRARY charge's fine, student and amount never change/;
    const manual = await charge(studentB, null, "40.00", "MANUAL");
    expect(await refusal(m.prisma.studentFeeCharge.update({ where: { id: manual.id }, data: { source: "LIBRARY", sourceRef: f.id } }))).toMatch(sourceChange);
    const ok = await charge(studentB, f.id, "40.00");
    expect(await refusal(m.prisma.studentFeeCharge.update({ where: { id: ok.id }, data: { source: "MANUAL" } }))).toMatch(sourceChange);
    expect(await refusal(m.prisma.studentFeeCharge.update({ where: { id: ok.id }, data: { source: "TRANSPORT" } }))).toMatch(sourceChange);
    // Its fine, student and amount are frozen.
    expect(await refusal(m.prisma.studentFeeCharge.update({ where: { id: ok.id }, data: { sourceRef: staffFine.id } }))).toMatch(frozen);
    expect(await refusal(m.prisma.studentFeeCharge.update({ where: { id: ok.id }, data: { amount: "41.00" } }))).toMatch(frozen);
    expect(await refusal(m.prisma.$executeRaw`UPDATE student_fee_charge SET student_id = ${studentA} WHERE id = ${ok.id}`)).toMatch(frozen);
    // A MANUAL row is never touched by the guards (its amount changes freely at the database level).
    await m.prisma.studentFeeCharge.update({ where: { id: manual.id }, data: { amount: "41.00" } });
    // The fine's amount is fixed while a live charge exists, even though the fine is still OPEN.
    expect(await refusal(setStatus(f.id, { amount: "45.00" }))).toMatch(/the amount can change only while the fine is OPEN with no live fee charge/);
    await m.prisma.studentFeeCharge.update({ where: { id: ok.id }, data: { deletedAt: new Date() } }); // a soft delete takes only the lock
    await setStatus(f.id, { amount: "45.00" }); // no live charge any more
    // Un-deleting is re-checked: the fine's amount is now 45.00, the charge says 40.00.
    expect(await refusal(m.prisma.studentFeeCharge.update({ where: { id: ok.id }, data: { deletedAt: null } }))).toMatch(wrong);
    await m.prisma.studentFeeCharge.update({ where: { id: manual.id }, data: { deletedAt: new Date() } });
  }, 120_000);

  it("physical delete: LIBRARY charges are refused (soft delete still works); MANUAL / TRANSPORT unaffected; the switch is transaction-local", async () => {
    const neverDeleted = /a LIBRARY charge is never physically deleted/;
    const f1 = await freshFine("8.00");
    const c1 = await charge(studentB, f1.id, "8.00");
    expect(await refusal(m.prisma.studentFeeCharge.delete({ where: { id: c1.id } }))).toMatch(neverDeleted);
    expect(await refusal(m.prisma.$executeRaw`DELETE FROM student_fee_charge WHERE id = ${c1.id}`)).toMatch(neverDeleted);
    // Soft delete is the supported path, and a soft-deleted LIBRARY row is still refused a physical delete.
    await m.prisma.studentFeeCharge.update({ where: { id: c1.id }, data: { deletedAt: new Date(), version: { increment: 1 } } });
    expect(await refusal(m.prisma.studentFeeCharge.delete({ where: { id: c1.id } }))).toMatch(neverDeleted);
    expect(await m.prisma.studentFeeCharge.count({ where: { id: c1.id } })).toBe(1);
    // MANUAL and TRANSPORT rows: the guard does not fire (WHEN OLD.source = 'LIBRARY').
    const manual = await charge(studentB, null, "8.00", "MANUAL");
    await m.prisma.studentFeeCharge.delete({ where: { id: manual.id } });
    const transport = await m.prisma.studentFeeCharge.create({
      data: { studentId: studentB, academicSessionId: sessionId, installmentId: q1, categoryId: cat, amount: "8.00", source: "TRANSPORT", sourceRef: `${run}-alloc`, note: "Transport (synthetic)" },
      select: { id: true },
    });
    await m.prisma.$executeRaw`DELETE FROM student_fee_charge WHERE id = ${transport.id}`;
    expect(await m.prisma.studentFeeCharge.count({ where: { id: { in: [manual.id, transport.id] } } })).toBe(0);
    // The maintenance switch works only inside the transaction that sets it; afterwards (same pool) deletes are refused again.
    const f2 = await freshFine("9.00");
    const c2 = await charge(studentB, f2.id, "9.00");
    await m.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT set_config('school_erp.allow_library_charge_delete', 'on', true) AS on`;
      await tx.studentFeeCharge.delete({ where: { id: c1.id } });
    });
    expect(await m.prisma.studentFeeCharge.count({ where: { id: c1.id } })).toBe(0);
    for (let i = 0; i < 3; i++) expect(await refusal(m.prisma.studentFeeCharge.delete({ where: { id: c2.id } }))).toMatch(neverDeleted);
    // TRUNCATE skips row triggers, so it has its own guard while LIBRARY charges exist (run in a transaction that is rolled
    // back if the guard ever failed to refuse). TRUNCATE of student_fee_charge is not tried: its many foreign keys already
    // refuse it, and CASCADE would lock the whole fee ledger on the shared Test branch.
    expect(
      await refusal(
        m.prisma.$transaction(async (tx) => {
          await tx.$executeRaw`TRUNCATE library_fine`;
          throw new Error("TRUNCATE was not refused (rolled back)");
        }),
      ),
    ).toMatch(/fines with fee charges are never deleted \(TRUNCATE refused\)/);
    expect(await m.prisma.libraryFine.count({ where: { id: { in: [f1.id, f2.id] } } })).toBe(2);
  }, 120_000);

  it("staff fine: OPEN -> SETTLED with a note (final); never CHARGED; a student fine is never SETTLED", async () => {
    const s = await fine(loanStaff, "DAMAGED", "15.00");
    expect(await refusal(setStatus(s.id, { status: "CHARGED" }))).toMatch(/CHARGED needs a student loan/);
    expect(await refusal(setStatus(s.id, { status: "SETTLED" }))).toMatch(/library_fine_settled/); // no note
    expect(await refusal(setStatus(s.id, { status: "SETTLED", settledNote: "   " }))).toMatch(/library_fine_settled/); // blank
    expect(await refusal(setStatus(s.id, { status: "SETTLED", settledNote: "" }))).toMatch(/library_fine_settled/); // empty
    await setStatus(s.id, { status: "SETTLED", settledNote: "Paid at the desk (synthetic)" });
    expect(await refusal(setStatus(s.id, { settledNote: "changed" }))).toMatch(/a SETTLED fine is final/);
    expect(await refusal(setStatus(s.id, { status: "WAIVED", waivedAt: new Date(), waiveReason: "x" }))).toMatch(/SETTLED -> WAIVED is not allowed/);
    const st = await fine(loanB, "LOST", "120.00");
    expect(await refusal(setStatus(st.id, { status: "SETTLED", settledNote: "cash" }))).toMatch(/only a staff fine is SETTLED at the desk/);
  }, 120_000);

  it("fine rows: created OPEN only; loan and kind fixed; amount > 0; one per kind per loan; waiver fields; actor SET NULL keeps a final fine", async () => {
    expect(await refusal(m.prisma.libraryFine.create({ data: { loanId: loanA, kind: "DAMAGED", amount: "5.00", status: "CHARGED" } }))).toMatch(/a new fine must be OPEN/);
    expect(await refusal(fine(loanA, "DAMAGED", "0.00"))).toMatch(/library_fine_amount/);
    const f = await fine(loanA, "DAMAGED", "5.00");
    await setStatus(f.id, { amount: "6.00" }); // allowed while OPEN
    expect(await refusal(fine(loanA, "DAMAGED", "7.00"))).toMatch(/library_fine_loan_id_kind_key|Unique constraint/);
    expect(await refusal(setStatus(f.id, { kind: "LOST" }))).toMatch(/loan and kind never change/);
    expect(await refusal(setStatus(f.id, { loanId: loanB }))).toMatch(/loan and kind never change/);
    // WAIVED needs waived_at and a reason (CHECK); waived_at without WAIVED is refused.
    expect(await refusal(setStatus(f.id, { status: "WAIVED" }))).toMatch(/library_fine_waived/);
    expect(await refusal(setStatus(f.id, { waivedAt: new Date() }))).toMatch(/library_fine_waived/);
    expect(await refusal(setStatus(f.id, { status: "WAIVED", waivedAt: new Date(), waiveReason: "  " }))).toMatch(/library_fine_waived/);
    expect(await refusal(setStatus(f.id, { settledNote: "note on an open fine" }))).toMatch(/library_fine_settled/);
    expect(await refusal(setStatus(f.id, { waiveReason: "reason on an open fine" }))).toMatch(/library_fine_waived/);
    expect(await refusal(setStatus(f.id, { waivedById: waiverUserId }))).toMatch(/library_fine_waived/);
    // Status / amount changes are refused outside READ COMMITTED (the guard must see charges committed meanwhile).
    expect(await refusal(m.prisma.$transaction(async (tx) => tx.libraryFine.update({ where: { id: f.id }, data: { amount: "6.50" } }), { isolationLevel: "RepeatableRead" }))).toMatch(/run at READ COMMITTED/);
    // A fine with no charges at all may be deleted (e.g. a draft entered in error); one with charges may not (test 1).
    const scratch = await freshFine("3.00");
    await m.prisma.libraryFine.delete({ where: { id: scratch.id } });
    // A waiver by a user who is later deleted: the FK sets waived_by_id NULL and the trigger allows exactly that.
    const temp = await user("tmpwaiver", "LIBRARIAN");
    await setStatus(f.id, { status: "WAIVED", waivedAt: new Date(), waiveReason: "Synthetic", waivedById: temp.id });
    await m.prisma.user.delete({ where: { id: temp.id } });
    const after = await m.prisma.libraryFine.findUniqueOrThrow({ where: { id: f.id }, select: { status: true, waivedById: true, waiveReason: true } });
    expect(after).toEqual({ status: "WAIVED", waivedById: null, waiveReason: "Synthetic" });
  }, 120_000);

  it("concurrency: separate transactions serialize on the fine row; the loser waits, then is refused (or succeeds) correctly", async () => {
    const waive = (id: string, reason = "Synthetic race waiver") => setStatus(id, { status: "WAIVED", waivedAt: new Date(), waiveReason: reason });

    // 1. Charge insert first (open transaction), then a waiver: the waiver WAITS, then sees the committed charge -> refused.
    let f = await freshFine();
    let h = await hold((tx) => tx.studentFeeCharge.create({ data: { studentId: studentB, academicSessionId: sessionId, installmentId: q1, categoryId: cat, amount: "12.00", source: "LIBRARY", sourceRef: f.id, note: "race" } }));
    let loser = refusal(waive(f.id));
    expect(await blocked(loser)).toBe(true);
    h.release();
    await h.done;
    expect(await loser).toMatch(/remove the live LIBRARY fee charge before waiving/);
    expect(await liveLibraryCharges(f.id)).toHaveLength(1);

    // 2. Waiver first (open transaction), then a charge insert: the insert WAITS on the fine lock, then sees WAIVED -> refused.
    f = await freshFine();
    h = await hold((tx) => tx.libraryFine.update({ where: { id: f.id }, data: { status: "WAIVED", waivedAt: new Date(), waiveReason: "Synthetic" } }));
    loser = refusal(charge(studentB, f.id, "12.00"));
    expect(await blocked(loser)).toBe(true);
    h.release();
    await h.done;
    expect(await loser).toMatch(/a LIBRARY charge must match an open or charged fine/);
    expect(await liveLibraryCharges(f.id)).toHaveLength(0);

    // 3. Charge insert first, then an amount change on the still-OPEN fine: waits, then refused (a live charge now exists).
    f = await freshFine();
    h = await hold((tx) => tx.studentFeeCharge.create({ data: { studentId: studentB, academicSessionId: sessionId, installmentId: q1, categoryId: cat, amount: "12.00", source: "LIBRARY", sourceRef: f.id, note: "race" } }));
    loser = refusal(setStatus(f.id, { amount: "13.00" }));
    expect(await blocked(loser)).toBe(true);
    h.release();
    await h.done;
    expect(await loser).toMatch(/the amount can change only while the fine is OPEN with no live fee charge/);

    // 4. Two charge inserts for the same fine: the second waits, then the partial unique refuses it.
    f = await freshFine();
    h = await hold((tx) => tx.studentFeeCharge.create({ data: { studentId: studentB, academicSessionId: sessionId, installmentId: q1, categoryId: cat, amount: "12.00", source: "LIBRARY", sourceRef: f.id, note: "race" } }));
    loser = refusal(charge(studentB, f.id, "12.00"));
    expect(await blocked(loser)).toBe(true);
    h.release();
    await h.done;
    expect(await loser).toMatch(/student_fee_charge_library_fine_key|Unique constraint/);
    expect(await liveLibraryCharges(f.id)).toHaveLength(1);

    // 5. Soft delete of the live charge first, then the waiver: the waiver waits, then SUCCEEDS (no false refusal).
    f = await freshFine();
    const live = await charge(studentB, f.id, "12.00");
    await setStatus(f.id, { status: "CHARGED" });
    h = await hold((tx) => tx.studentFeeCharge.update({ where: { id: live.id }, data: { deletedAt: new Date(), version: { increment: 1 } } }));
    const winner = waive(f.id);
    expect(await blocked(winner.then(() => "done"))).toBe(true);
    h.release();
    await h.done;
    await winner;
    expect((await m.prisma.libraryFine.findUniqueOrThrow({ where: { id: f.id }, select: { status: true } })).status).toBe("WAIVED");

    // 6. Two waivers of one fine: the second waits on the row, then finds it already WAIVED (details differ) -> refused.
    f = await freshFine();
    h = await hold((tx) => tx.libraryFine.update({ where: { id: f.id }, data: { status: "WAIVED", waivedAt: new Date(), waiveReason: "First" } }));
    loser = refusal(waive(f.id, "Second"));
    expect(await blocked(loser)).toBe(true);
    h.release();
    await h.done;
    expect(await loser).toMatch(/a WAIVED fine is final/);
    expect((await m.prisma.libraryFine.findUniqueOrThrow({ where: { id: f.id }, select: { waiveReason: true } })).waiveReason).toBe("First");

    // 7. Service lock order (lockFeeSetup -> fine row) on both sides: no deadlock; the second simply waits its turn.
    f = await freshFine();
    const lockFeeSetup = async (tx: Tx) => tx.$queryRaw`SELECT 1 AS locked FROM (SELECT pg_advisory_xact_lock(hashtext('school_erp.fees.setup'))) AS l`;
    h = await hold(async (tx) => {
      await lockFeeSetup(tx);
      await tx.studentFeeCharge.create({ data: { studentId: studentB, academicSessionId: sessionId, installmentId: q1, categoryId: cat, amount: "12.00", source: "LIBRARY", sourceRef: f.id, note: "race" } });
    });
    const second = m.prisma.$transaction(async (tx) => {
      await lockFeeSetup(tx);
      return tx.libraryFine.update({ where: { id: f.id }, data: { status: "CHARGED" } });
    });
    expect(await blocked(second.then(() => "done"))).toBe(true);
    h.release();
    await h.done;
    await second;
    expect((await m.prisma.libraryFine.findUniqueOrThrow({ where: { id: f.id }, select: { status: true } })).status).toBe("CHARGED");
  }, 180_000);

  it("loans, blocks, copies, books, categories: CHECKs, partial uniques and RESTRICT foreign keys", async () => {
    const { prisma } = m;
    // Loan borrower XOR and kind agreement.
    const base = { copyId: copies[3]!, academicSessionId: sessionId, issuedOn: d(`${Y}-06-01`), dueOn: d(`${Y}-06-15`) };
    expect(await refusal(prisma.libraryLoan.create({ data: { ...base, borrowerKind: "STUDENT", studentId: studentA, employeeId } }))).toMatch(/library_loan_borrower/);
    expect(await refusal(prisma.libraryLoan.create({ data: { ...base, borrowerKind: "STUDENT" } }))).toMatch(/library_loan_borrower/);
    expect(await refusal(prisma.libraryLoan.create({ data: { ...base, borrowerKind: "EMPLOYEE", studentId: studentA } }))).toMatch(/library_loan_borrower/);
    // Dates and renewals.
    expect(await refusal(loan(copies[3]!, { studentId: studentA }, { dueOn: d(`${Y}-05-31`) }))).toMatch(/library_loan_dates/);
    expect(await refusal(loan(copies[3]!, { studentId: studentA }, { returnedOn: d(`${Y}-05-31`) }))).toMatch(/library_loan_dates/);
    expect(await refusal(loan(copies[3]!, { studentId: studentA }, { renewals: 21 }))).toMatch(/library_loan_renewals/);
    expect(await refusal(loan(copies[3]!, { studentId: studentA }, { returnedById: waiverUserId }))).toMatch(/library_loan_returned_by/);
    // One open loan per copy; a returned loan frees it.
    expect(await refusal(loan(copies[0]!, { studentId: studentB }))).toMatch(/library_loan_open_copy_key|Unique constraint/);
    const done = await loan(copies[3]!, { studentId: studentA }, { returnedOn: d(`${Y}-06-10`) });
    await loan(copies[3]!, { studentId: studentB });
    // RESTRICT: a copy with loans, a loan with fines, a student or session with loans, a book with copies, a category with books.
    expect(await refusal(prisma.libraryCopy.delete({ where: { id: copies[3]! } }))).toMatch(/library_loan_copy_id_fkey|Foreign key/);
    await fine(done.id, "OVERDUE", "2.00");
    expect(await refusal(prisma.libraryLoan.delete({ where: { id: done.id } }))).toMatch(/library_fine_loan_id_fkey|Foreign key/);
    // People and sessions have other RESTRICT references, so a delete could be refused by another FK first: read the
    // library FKs' delete rules from the catalogue instead ('r' = RESTRICT, 'n' = SET NULL).
    const rules = await prisma.$queryRaw<{ conname: string; confdeltype: string }[]>`
      SELECT conname, confdeltype::text AS confdeltype FROM pg_constraint
      WHERE contype = 'f' AND conrelid::regclass::text IN ('library_book', 'library_copy', 'library_loan', 'library_fine', 'library_borrower_block')
      ORDER BY conname`;
    expect(Object.fromEntries(rules.map((r) => [r.conname, r.confdeltype]))).toEqual({
      library_book_category_id_fkey: "r",
      library_borrower_block_blocked_by_id_fkey: "n",
      library_borrower_block_employee_id_fkey: "r",
      library_borrower_block_lifted_by_id_fkey: "n",
      library_borrower_block_student_id_fkey: "r",
      library_copy_book_id_fkey: "r",
      library_fine_loan_id_fkey: "r",
      library_fine_waived_by_id_fkey: "n",
      library_loan_academic_session_id_fkey: "r",
      library_loan_copy_id_fkey: "r",
      library_loan_employee_id_fkey: "r",
      library_loan_issued_by_id_fkey: "n",
      library_loan_returned_by_id_fkey: "n",
      library_loan_student_id_fkey: "r",
    });
    expect(await refusal(prisma.libraryBook.delete({ where: { id: bookId } }))).toMatch(/library_copy_book_id_fkey|Foreign key/);
    expect(await refusal(prisma.libraryCategory.delete({ where: { id: libCategory } }))).toMatch(/library_book_category_id_fkey|Foreign key/);
    expect(await refusal(loan("no-such-copy", { studentId: studentA }))).toMatch(/library_loan_copy_id_fkey|Foreign key/);

    // Copies: withdrawn reason iff WITHDRAWN; price >= 0; trimmed accession; unique accession.
    expect(await refusal(prisma.libraryCopy.update({ where: { id: copies[4]! }, data: { status: "WITHDRAWN" } }))).toMatch(/library_copy_withdrawn/);
    expect(await refusal(prisma.libraryCopy.update({ where: { id: copies[4]! }, data: { withdrawnReason: "Torn" } }))).toMatch(/library_copy_withdrawn/);
    expect(await refusal(prisma.libraryCopy.update({ where: { id: copies[4]! }, data: { price: "-1.00" } }))).toMatch(/library_copy_price/);
    expect(await refusal(prisma.libraryCopy.create({ data: { bookId, accessionNo: ` ${tag}-GX` } }))).toMatch(/library_copy_accession/);
    expect(await refusal(prisma.libraryCopy.create({ data: { bookId, accessionNo: `${tag}-G4` } }))).toMatch(/library_copy_accession_no_key|Unique constraint/);
    // Books and categories.
    expect(await refusal(prisma.libraryBook.create({ data: { title: "T", titleKey: "t", authors: "A", categoryId: libCategory, isbn: "12345" } }))).toMatch(/library_book_isbn/);
    expect(await refusal(prisma.libraryBook.create({ data: { title: "T", titleKey: "t", authors: "A", categoryId: libCategory, publishedYear: 1200 } }))).toMatch(/library_book_year/);
    expect(await refusal(prisma.libraryBook.create({ data: { title: "T", titleKey: "t", authors: "  ", categoryId: libCategory } }))).toMatch(/library_book_authors/);
    expect(await refusal(prisma.libraryCategory.create({ data: { name: `${run} X`, nameKey: `${run} X` } }))).toMatch(/library_category_name/);
    expect(await refusal(prisma.libraryCategory.create({ data: { name: `${run} fiction`, nameKey: `${run} fiction` } }))).toMatch(/library_category_name_key_key|Unique constraint/);

    // Blocks: borrower XOR; one active block per borrower; lifting needs a reason and a later time; lifted allows a new one.
    expect(await refusal(prisma.libraryBorrowerBlock.create({ data: { borrowerKind: "STUDENT", studentId: studentA, employeeId, reason: "x" } }))).toMatch(/library_block_borrower/);
    expect(await refusal(prisma.libraryBorrowerBlock.create({ data: { borrowerKind: "EMPLOYEE", reason: "x" } }))).toMatch(/library_block_borrower/);
    expect(await refusal(prisma.libraryBorrowerBlock.create({ data: { borrowerKind: "STUDENT", studentId: studentA, reason: " " } }))).toMatch(/library_block_reason/);
    const b = await prisma.libraryBorrowerBlock.create({ data: { borrowerKind: "STUDENT", studentId: studentA, reason: "Synthetic overdue books" }, select: { id: true, blockedAt: true } });
    expect(await refusal(prisma.libraryBorrowerBlock.create({ data: { borrowerKind: "STUDENT", studentId: studentA, reason: "again" } }))).toMatch(/library_block_active_student_key|Unique constraint/);
    expect(await refusal(prisma.libraryBorrowerBlock.update({ where: { id: b.id }, data: { liftedAt: new Date() } }))).toMatch(/library_block_lifted/);
    expect(await refusal(prisma.libraryBorrowerBlock.update({ where: { id: b.id }, data: { liftedById: waiverUserId } }))).toMatch(/library_block_lifted/);
    expect(await refusal(prisma.libraryBorrowerBlock.update({ where: { id: b.id }, data: { liftedAt: new Date(b.blockedAt.getTime() - 60_000), liftReason: "x" } }))).toMatch(/library_block_lifted/);
    await prisma.libraryBorrowerBlock.update({ where: { id: b.id }, data: { liftedAt: new Date(), liftReason: "Books returned" } });
    await prisma.libraryBorrowerBlock.create({ data: { borrowerKind: "STUDENT", studentId: studentA, reason: "Synthetic second block" } });
    const e1 = await prisma.libraryBorrowerBlock.create({ data: { borrowerKind: "EMPLOYEE", employeeId, reason: "Synthetic" }, select: { id: true } });
    expect(await refusal(prisma.libraryBorrowerBlock.create({ data: { borrowerKind: "EMPLOYEE", employeeId, reason: "again" } }))).toMatch(/library_block_active_employee_key|Unique constraint/);
    expect(e1.id).toBeTruthy();
  }, 120_000);
});
