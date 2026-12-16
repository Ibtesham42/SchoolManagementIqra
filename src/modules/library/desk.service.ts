import Decimal from "decimal.js";
import { prisma, type Tx } from "@/lib/db";
import { audit, type AuditActor } from "@/lib/audit";
import { isTransactionBusy, isUniqueViolationOf } from "@/lib/db-errors";
import { ConflictError, NotFoundError, ServiceBusyError, ValidationError } from "@/lib/errors";
import { todayInTimeZone } from "@/lib/format";
import { moneyString } from "@/lib/money";
import type { AuthContext } from "@/lib/rbac/authorize";
import { lockSessionShared } from "@/modules/academic/academic.tx";
import { LIBRARY_CHARGE_NOTE, libraryFinesWithoutLiveChargeTx, postLibraryFineTx } from "@/modules/fees/library-charges.tx";
import { libraryBorrowerEmployeeTx, libraryEmployeeLabelsTx, lockLibraryBorrowerEmployeeTx, searchLibraryBorrowerEmployeesTx } from "@/modules/hr/hr.tx";
import { readLibraryDeskTx } from "@/modules/settings/settings.service";
import { enrollmentSummary, lockStudentShared, searchEnrollments, studentLabels } from "@/modules/students/enrollment-reads.tx";
import { borrowerProblem, daysLate, dueDate, issueProblem, overdueFine, renewal, replacementCharge, type BorrowerKind, type LoanRule } from "./library-rules";
import { assertDeskRead, assertLibraryIssue, assertLibraryManage, assertLibraryRead, canManageLibrary } from "./library.policy";
import type { BlockInput, BorrowerRef, IssueInput, LiftBlockInput, RenewInput, ReturnInput } from "./library.schemas";
import { setLockTimeout } from "./library.tx";

/** Desk and fine writes re-sync fee charges (fees lock + several statements): 30 s like fee collection's budget, not the 15 s default (Test-branch latency, KI-113 / KI-118). */
const LIBRARY_TX = { timeout: 30_000 } as const;

/**
 * Phase 7B-M3 / M4 — the issue / return desk (PHASE_7_PLAN §2.4, §2.7; O11–O15; L2). `library.issue` (ALL) issues,
 * returns and renews; borrower names are shown only to `library.issue` / `library.manage` holders, never to
 * `library.read`. Blocks (L2) need `library.manage`.
 *
 * Concurrency (ADR-053): every write takes the per-borrower advisory lock FIRST, then the borrower row FOR SHARE (a
 * leaving / status change waits), then copies FOR UPDATE in id order, then loans. The partial unique
 * `library_loan_open_copy_key` makes a second open loan of a copy impossible even if a lock were missed.
 * Return: borrower → copy → loan → fine insert → (student) lockFeeSetup → LIBRARY charge → fine CHARGED (§2.7).
 */
const actorOf = (ctx: AuthContext): AuditActor => ({ userId: ctx.userId, label: ctx.username, ipHash: ctx.ipHash, requestId: ctx.requestId });
const OPEN_COPY_KEY = { index: "library_loan_open_copy_key", fields: ["copy_id"] };
const BLOCK_STUDENT_KEY = { index: "library_block_active_student_key", fields: ["student_id"] };
const BLOCK_EMPLOYEE_KEY = { index: "library_block_active_employee_key", fields: ["employee_id"] };
const iso = (d: Date) => d.toISOString().slice(0, 10);
const PAGE_SIZE = 25;

const mapErrors = (e: unknown): never => {
  if (isTransactionBusy(e)) throw new ServiceBusyError();
  if (isUniqueViolationOf(e, OPEN_COPY_KEY)) throw new ConflictError("One of these books was just issued at another desk. Check the books and try again.");
  if (isUniqueViolationOf(e, BLOCK_STUDENT_KEY) || isUniqueViolationOf(e, BLOCK_EMPLOYEE_KEY)) throw new ConflictError("This borrower is already blocked.");
  throw e;
};

const borrowerWhere = (ref: { kind: BorrowerKind; borrowerId: string }) => (ref.kind === "STUDENT" ? { studentId: ref.borrowerId } : { employeeId: ref.borrowerId });

/** Per-borrower advisory lock (plan §2.4): taken before any copy lock, so two desks can't pass the limit. */
async function lockBorrowerTx(tx: Tx, kind: BorrowerKind, id: string) {
  await setLockTimeout(tx);
  await tx.$queryRaw`SELECT 1 AS locked FROM (SELECT pg_advisory_xact_lock(hashtext(${`school_erp.library.borrower:${kind}:${id}`}))) AS l`;
}

type Desk = Awaited<ReturnType<typeof readLibraryDeskTx>>;
type BorrowerHeader = { kind: BorrowerKind; id: string; code: string; name: string; detail: string; problem: string | null };

/** Borrower facts under the borrower lock (row FOR SHARE when `lock`): who it is and whether they may borrow now (L2). */
async function borrowerTx(tx: Tx, desk: Desk, ref: { kind: BorrowerKind; borrowerId: string }, lock: boolean): Promise<BorrowerHeader> {
  if (ref.kind === "STUDENT") {
    if (lock && !(await lockStudentShared(tx, ref.borrowerId))) throw new NotFoundError("Student not found.");
    const sessionStatus = desk.currentSessionId ? await lockSessionShared(tx, desk.currentSessionId) : null;
    const e = desk.currentSessionId ? await enrollmentSummary(tx, ref.borrowerId, desk.currentSessionId) : null;
    if (!e) {
      const label = (await studentLabels(tx, [ref.borrowerId])).get(ref.borrowerId);
      if (!label) throw new NotFoundError("Student not found.");
      return { kind: "STUDENT", id: ref.borrowerId, code: label.studentCode, name: label.fullName, detail: "Not enrolled in the current session", problem: borrowerProblem({ kind: "STUDENT", enrollmentStatus: null, sessionStatus, deleted: false }) };
    }
    return { kind: "STUDENT", id: ref.borrowerId, code: e.studentCode, name: e.fullName, detail: `${e.className} ${e.sectionCode}`, problem: borrowerProblem({ kind: "STUDENT", enrollmentStatus: e.status, sessionStatus, deleted: false }) };
  }
  const emp = lock ? await lockLibraryBorrowerEmployeeTx(tx, ref.borrowerId) : await libraryBorrowerEmployeeTx(tx, ref.borrowerId);
  if (!emp) throw new NotFoundError("Staff member not found.");
  return { kind: "EMPLOYEE", id: emp.id, code: emp.employeeCode, name: emp.fullName, detail: "Staff", problem: borrowerProblem({ kind: "EMPLOYEE", employmentStatus: emp.employmentStatus, deleted: false }) };
}

const ruleOf = (desk: Desk, kind: BorrowerKind): LoanRule | null => desk.settings.loanRules[kind];

/** The library rules (O11, O15) for the Rules page: any library reader (non-sensitive configuration). */
export async function getLibraryRules(ctx: AuthContext) {
  assertLibraryRead(ctx);
  const desk = await readLibraryDeskTx(prisma);
  return { ...desk.settings, hasCurrentSession: desk.currentSessionId !== null };
}

// ─── Reads ────────────────────────────────────────────────────────────────────────────────────────────────────────

/** Desk search: students of the current session (ID, admission number, name) and staff (code, name). ≤ 20 each. */
export async function searchBorrowers(ctx: AuthContext, query: string) {
  assertDeskRead(ctx);
  const desk = await readLibraryDeskTx(prisma);
  const [students, staff] = await Promise.all([
    desk.currentSessionId ? searchEnrollments(prisma, desk.currentSessionId, query) : Promise.resolve([]),
    searchLibraryBorrowerEmployeesTx(prisma, query),
  ]);
  return {
    noCurrentSession: !desk.currentSessionId,
    students: students.map((s) => ({ id: s.studentId, code: s.studentCode, name: s.fullName, detail: `${s.className} ${s.sectionCode}`, status: s.status })),
    staff: staff.map((s) => ({ id: s.id, code: s.employeeCode, name: s.fullName, status: s.employmentStatus })),
  };
}

/** One borrower at the desk: header, rule, active block, open loans (with the fine so far) and unsettled fines. */
export async function getBorrower(ctx: AuthContext, ref: BorrowerRef) {
  assertDeskRead(ctx);
  const desk = await readLibraryDeskTx(prisma);
  const today = todayInTimeZone(desk.timezone);
  return prisma.$transaction(async (tx) => {
    const header = await borrowerTx(tx, desk, ref, false);
    const [block, loans, fines] = await Promise.all([
      tx.libraryBorrowerBlock.findFirst({ where: { ...borrowerWhere(ref), liftedAt: null }, select: { id: true, reason: true, blockedAt: true, version: true } }),
      tx.libraryLoan.findMany({
        where: { ...borrowerWhere(ref), returnedOn: null },
        orderBy: [{ dueOn: "asc" }, { id: "asc" }],
        take: 50,
        select: { id: true, issuedOn: true, dueOn: true, renewals: true, version: true, copy: { select: { accessionNo: true, book: { select: { title: true } } } } },
      }),
      tx.libraryFine.findMany({
        where: { loan: borrowerWhere(ref), status: { in: ["OPEN", "CHARGED"] } },
        orderBy: [{ createdAt: "desc" }],
        take: 50,
        select: { id: true, kind: true, amount: true, status: true, version: true, createdAt: true, loan: { select: { copy: { select: { accessionNo: true } } } } },
      }),
    ]);
    const rule = ruleOf(desk, ref.kind);
    const finesApply = ref.kind === "STUDENT" || desk.settings.fines.staffFines;
    return {
      borrower: header,
      today,
      rule,
      block: block ? { ...block, blockedAt: block.blockedAt.toISOString() } : null,
      loans: loans.map((l) => {
        const late = daysLate(iso(l.dueOn), today);
        const fine = finesApply ? overdueFine(late, desk.settings.fines) : null;
        const r = renewal({ rule, renewals: l.renewals, dueOn: iso(l.dueOn), returnedOn: null, today, blocked: block !== null });
        return { id: l.id, version: l.version, accessionNo: l.copy.accessionNo, title: l.copy.book.title, issuedOn: iso(l.issuedOn), dueOn: iso(l.dueOn), renewals: l.renewals, daysLate: late, fineSoFar: fine ? moneyString(fine) : null, canRenew: r.ok, renewProblem: r.ok ? null : r.problem };
      }),
      fines: fines.map((f) => ({ id: f.id, kind: f.kind, amount: f.amount.toFixed(2), status: f.status, version: f.version, accessionNo: f.loan.copy.accessionNo, createdAt: f.createdAt.toISOString() })),
    };
  }, LIBRARY_TX);
}

/** Overdue loans (due before today), oldest first, 25 per page, with borrower labels (desk holders only). */
export async function listOverdue(ctx: AuthContext, page: number) {
  assertDeskRead(ctx);
  const desk = await readLibraryDeskTx(prisma);
  const today = todayInTimeZone(desk.timezone);
  const where = { returnedOn: null, dueOn: { lt: new Date(today) } };
  const [total, rows] = await Promise.all([
    prisma.libraryLoan.count({ where }),
    prisma.libraryLoan.findMany({
      where,
      orderBy: [{ dueOn: "asc" }, { id: "asc" }],
      skip: (page - 1) * PAGE_SIZE,
      take: PAGE_SIZE,
      select: { id: true, borrowerKind: true, studentId: true, employeeId: true, issuedOn: true, dueOn: true, copy: { select: { accessionNo: true, book: { select: { title: true } } } } },
    }),
  ]);
  const labels = await borrowerLabels(rows);
  return {
    today,
    total,
    page,
    pageSize: PAGE_SIZE,
    rows: rows.map((r) => ({
      id: r.id,
      kind: r.borrowerKind,
      borrowerId: (r.studentId ?? r.employeeId)!,
      borrower: labels.get((r.studentId ?? r.employeeId)!) ?? { code: "—", name: "(record removed)" },
      accessionNo: r.copy.accessionNo,
      title: r.copy.book.title,
      issuedOn: iso(r.issuedOn),
      dueOn: iso(r.dueOn),
      daysLate: daysLate(iso(r.dueOn), today),
    })),
  };
}

/** Code + name for student / staff borrowers (directory tier). Shared with the fines register and reports. */
export async function borrowerLabels(rows: readonly { studentId: string | null; employeeId: string | null }[]): Promise<Map<string, { code: string; name: string }>> {
  const sIds = [...new Set(rows.flatMap((r) => (r.studentId ? [r.studentId] : [])))];
  const eIds = [...new Set(rows.flatMap((r) => (r.employeeId ? [r.employeeId] : [])))];
  const [s, e] = await Promise.all([studentLabels(prisma, sIds), libraryEmployeeLabelsTx(prisma, eIds)]);
  const out = new Map<string, { code: string; name: string }>();
  for (const [id, v] of s) out.set(id, { code: v.studentCode, name: v.fullName });
  for (const [id, v] of e) out.set(id, { code: v.employeeCode, name: v.fullName });
  return out;
}

// ─── Issue ────────────────────────────────────────────────────────────────────────────────────────────────────────

export async function issueCopies(ctx: AuthContext, input: IssueInput) {
  assertLibraryIssue(ctx);
  try {
    return await prisma.$transaction(async (tx) => {
      const desk = await readLibraryDeskTx(tx);
      if (!desk.currentSessionId) throw new ConflictError("Set the current academic session in Settings before issuing books.");
      const today = todayInTimeZone(desk.timezone);
      await lockBorrowerTx(tx, input.kind, input.borrowerId);
      const b = await borrowerTx(tx, desk, input, true);
      if (b.problem) throw new ConflictError(b.problem);
      const [blocked, openLoans] = await Promise.all([
        tx.libraryBorrowerBlock.count({ where: { ...borrowerWhere(input), liftedAt: null } }),
        tx.libraryLoan.count({ where: { ...borrowerWhere(input), returnedOn: null } }),
      ]);
      const rule = ruleOf(desk, input.kind);
      const problem = issueProblem({ rule, openLoans, count: input.accessionNos.length, blocked: blocked > 0, overdueOpen: 0 });
      if (problem || !rule) throw new ConflictError(problem ?? "Set the library loan rules first.");
      const copies = await tx.libraryCopy.findMany({ where: { accessionNo: { in: input.accessionNos }, book: { deletedAt: null } }, select: { id: true, accessionNo: true }, orderBy: { id: "asc" } });
      const missing = input.accessionNos.filter((a) => !copies.some((c) => c.accessionNo === a));
      if (missing.length) throw new ValidationError(`No book with accession number ${missing.slice(0, 3).join(", ")}.`, [{ path: "accessionNos", message: "Check the accession numbers." }]);
      // Copies FOR UPDATE in id order (deadlock-free across desks), then each must be AVAILABLE.
      const locked = await tx.$queryRaw<{ id: string; accession_no: string; status: string }[]>`
        SELECT c.id, c.accession_no, CASE WHEN b.deleted_at IS NULL THEN c.status::text ELSE 'WITHDRAWN' END AS status
          FROM library_copy c JOIN library_book b ON b.id = c.book_id WHERE c.id = ANY(${copies.map((c) => c.id)}::text[]) ORDER BY c.id FOR UPDATE OF c`;
      const unavailable = locked.filter((c) => c.status !== "AVAILABLE");
      if (unavailable.length) {
        const why = (s: string) => (s === "ISSUED" ? "already issued" : s === "WITHDRAWN" ? "withdrawn" : s.toLowerCase());
        throw new ConflictError(`Can't issue: ${unavailable.slice(0, 3).map((c) => `${c.accession_no} (${why(c.status)})`).join(", ")}.`);
      }
      const due = dueDate(today, rule);
      await tx.libraryLoan.createMany({
        data: locked.map((c) => ({ copyId: c.id, borrowerKind: input.kind, ...borrowerWhere(input), academicSessionId: desk.currentSessionId!, issuedOn: new Date(today), dueOn: new Date(due), issuedById: ctx.userId })),
      });
      await tx.libraryCopy.updateMany({ where: { id: { in: locked.map((c) => c.id) } }, data: { status: "ISSUED", version: { increment: 1 } } });
      await audit(tx, actorOf(ctx), { action: "library.loan.issue", entityType: input.kind === "STUDENT" ? "Student" : "Employee", entityId: input.borrowerId, after: { accessionNos: locked.map((c) => c.accession_no), issuedOn: today, dueOn: due, academicSessionId: desk.currentSessionId } });
      return { count: locked.length, dueOn: due, borrower: { code: b.code, name: b.name } };
    }, LIBRARY_TX);
  } catch (e) {
    return mapErrors(e);
  }
}

// ─── Return (with lost / damaged, M4) ────────────────────────────────────────────────────────────────────────────

export interface ReturnResult {
  accessionNo: string;
  title: string;
  daysLate: number;
  fines: { kind: "OVERDUE" | "LOST" | "DAMAGED"; amount: string; status: "OPEN" | "CHARGED" }[];
  borrower: { kind: BorrowerKind; id: string };
}

export async function returnCopy(ctx: AuthContext, input: ReturnInput): Promise<ReturnResult> {
  assertLibraryIssue(ctx);
  try {
    return await prisma.$transaction(async (tx) => {
      const desk = await readLibraryDeskTx(tx);
      const today = todayInTimeZone(desk.timezone);
      const pre = await tx.libraryLoan.findFirst({ where: { returnedOn: null, copy: { accessionNo: input.accessionNo } }, select: { borrowerKind: true, studentId: true, employeeId: true } });
      if (!pre) {
        const exists = await tx.libraryCopy.count({ where: { accessionNo: input.accessionNo } });
        throw exists ? new ConflictError(`${input.accessionNo} is not on loan.`) : new NotFoundError(`No book with accession number ${input.accessionNo}.`);
      }
      const kind = pre.borrowerKind;
      const borrowerId = (pre.studentId ?? pre.employeeId)!;
      await lockBorrowerTx(tx, kind, borrowerId);
      const [copy] = await tx.$queryRaw<{ id: string; price: string | null }[]>`SELECT id, price::text AS price FROM library_copy WHERE accession_no = ${input.accessionNo} FOR UPDATE`;
      if (!copy) throw new NotFoundError(`No book with accession number ${input.accessionNo}.`);
      const [loan] = await tx.$queryRaw<{ id: string; due_on: Date; academic_session_id: string; student_id: string | null; employee_id: string | null }[]>`
        SELECT id, due_on, academic_session_id, student_id, employee_id FROM library_loan WHERE copy_id = ${copy.id} AND returned_on IS NULL FOR UPDATE`;
      // Returned at another desk while we waited (or re-issued to someone else — then this is that borrower's loan).
      if (!loan || (loan.student_id ?? loan.employee_id) !== borrowerId) throw new ConflictError(`${input.accessionNo} was just returned at another desk.`);
      const title = (await tx.libraryCopy.findUniqueOrThrow({ where: { id: copy.id }, select: { book: { select: { title: true } } } })).book.title;
      await tx.libraryLoan.update({ where: { id: loan.id }, data: { returnedOn: new Date(today), returnedById: ctx.userId, version: { increment: 1 } } });
      const nextStatus = input.condition === "OK" ? "AVAILABLE" : input.condition;
      await tx.libraryCopy.update({ where: { id: copy.id }, data: { status: nextStatus, version: { increment: 1 } } });

      // Fines (O11 overdue; O13 lost / damaged). Staff: overdue only when staffFines is on; a lost / damaged book is
      // always recorded (to settle with a note, or waive).
      const late = daysLate(iso(loan.due_on), today);
      const wanted: { kind: "OVERDUE" | "LOST" | "DAMAGED"; amount: Decimal }[] = [];
      if (kind === "STUDENT" || desk.settings.fines.staffFines) {
        const f = overdueFine(late, desk.settings.fines);
        if (f) wanted.push({ kind: "OVERDUE", amount: f });
      }
      if (input.condition !== "OK") {
        // Review M-2 (O12): a lower amount than the recorded price is a waiver — library.manage only. The desk may enter
        // a higher amount, or any amount when the copy has no price.
        if (input.charge !== null && copy.price !== null && new Decimal(input.charge).lt(copy.price) && !canManageLibrary(ctx)) {
          throw new ValidationError(`The recorded price of this copy is ₹${new Decimal(copy.price).toFixed(2)}. Only the librarian can charge less (or waive it in the fines register).`, [{ path: "charge", message: "Below the recorded price." }]);
        }
        const r = replacementCharge(input.charge, copy.price);
        if (r) wanted.push({ kind: input.condition, amount: r });
      }
      const fines: ReturnResult["fines"] = [];
      for (const w of wanted) {
        const fine = await tx.libraryFine.create({ data: { loanId: loan.id, kind: w.kind, amount: w.amount.toFixed(2) }, select: { id: true } });
        let status: "OPEN" | "CHARGED" = "OPEN";
        if (kind === "STUDENT") {
          const sessionIds = [loan.academic_session_id, ...(desk.currentSessionId ? [desk.currentSessionId] : [])];
          const posted = await postLibraryFineTx(tx, actorOf(ctx), { fineId: fine.id, note: LIBRARY_CHARGE_NOTE[w.kind], studentId: borrowerId, amount: w.amount.toFixed(2), sessionIds });
          if (posted.posted) {
            await tx.libraryFine.update({ where: { id: fine.id }, data: { status: "CHARGED", version: { increment: 1 } } });
            status = "CHARGED";
          }
        }
        fines.push({ kind: w.kind, amount: w.amount.toFixed(2), status });
      }
      await audit(tx, actorOf(ctx), {
        action: input.condition === "OK" ? "library.loan.return" : input.condition === "LOST" ? "library.loan.lost" : "library.loan.damaged",
        entityType: "LibraryLoan",
        entityId: loan.id,
        after: { accessionNo: input.accessionNo, returnedOn: today, daysLate: late, copyStatus: nextStatus, copyPrice: copy.price === null ? null : new Decimal(copy.price).toFixed(2), enteredCharge: input.charge, fines },
      });
      return { accessionNo: input.accessionNo, title, daysLate: late, fines, borrower: { kind, id: borrowerId } };
    }, LIBRARY_TX);
  } catch (e) {
    return mapErrors(e);
  }
}

// ─── Renew ────────────────────────────────────────────────────────────────────────────────────────────────────────

export async function renewLoan(ctx: AuthContext, input: RenewInput) {
  assertLibraryIssue(ctx);
  try {
    return await prisma.$transaction(async (tx) => {
      const desk = await readLibraryDeskTx(tx);
      const today = todayInTimeZone(desk.timezone);
      const pre = await tx.libraryLoan.findUnique({ where: { id: input.loanId }, select: { borrowerKind: true, studentId: true, employeeId: true } });
      if (!pre) throw new NotFoundError("Loan not found.");
      const ref = { kind: pre.borrowerKind, borrowerId: (pre.studentId ?? pre.employeeId)! };
      await lockBorrowerTx(tx, ref.kind, ref.borrowerId);
      const b = await borrowerTx(tx, desk, ref, true);
      if (b.problem) throw new ConflictError(b.problem);
      const [loan] = await tx.$queryRaw<{ id: string; due_on: Date; returned_on: Date | null; renewals: number; version: number }[]>`
        SELECT id, due_on, returned_on, renewals, version FROM library_loan WHERE id = ${input.loanId} FOR UPDATE`;
      if (!loan) throw new NotFoundError("Loan not found.");
      if (loan.version !== input.version) throw new ConflictError("This loan was changed at another desk. Reload and try again.");
      const blocked = (await tx.libraryBorrowerBlock.count({ where: { ...borrowerWhere(ref), liftedAt: null } })) > 0;
      const r = renewal({ rule: ruleOf(desk, ref.kind), renewals: loan.renewals, dueOn: iso(loan.due_on), returnedOn: loan.returned_on ? iso(loan.returned_on) : null, today, blocked });
      if (!r.ok) throw new ConflictError(r.problem);
      await tx.libraryLoan.update({ where: { id: loan.id }, data: { dueOn: new Date(r.dueOn), renewals: { increment: 1 }, version: { increment: 1 } } });
      await audit(tx, actorOf(ctx), { action: "library.loan.renew", entityType: "LibraryLoan", entityId: loan.id, before: { dueOn: iso(loan.due_on), renewals: loan.renewals }, after: { dueOn: r.dueOn, renewals: loan.renewals + 1 } });
      return { dueOn: r.dueOn };
    }, LIBRARY_TX);
  } catch (e) {
    return mapErrors(e);
  }
}

// ─── Borrower blocks (L2) ─────────────────────────────────────────────────────────────────────────────────────────

export async function blockBorrower(ctx: AuthContext, input: BlockInput) {
  assertLibraryManage(ctx);
  try {
    await prisma.$transaction(async (tx) => {
      const desk = await readLibraryDeskTx(tx);
      await lockBorrowerTx(tx, input.kind, input.borrowerId);
      await borrowerTx(tx, desk, input, true); // exists (NotFound otherwise)
      const b = await tx.libraryBorrowerBlock.create({ data: { borrowerKind: input.kind, ...borrowerWhere(input), reason: input.reason, blockedById: ctx.userId }, select: { id: true } });
      // The reason is free text about a person: kept on the row, not copied into the audit log.
      await audit(tx, actorOf(ctx), { action: "library.borrower.block", entityType: "LibraryBorrowerBlock", entityId: b.id, after: { kind: input.kind, borrowerId: input.borrowerId } });
    }, LIBRARY_TX);
  } catch (e) {
    mapErrors(e);
  }
}

export async function liftBlock(ctx: AuthContext, input: LiftBlockInput) {
  assertLibraryManage(ctx);
  try {
    await prisma.$transaction(async (tx) => {
      const pre = await tx.libraryBorrowerBlock.findUnique({ where: { id: input.blockId }, select: { borrowerKind: true, studentId: true, employeeId: true } });
      if (!pre) throw new NotFoundError("Block not found.");
      await lockBorrowerTx(tx, pre.borrowerKind, (pre.studentId ?? pre.employeeId)!);
      const [row] = await tx.$queryRaw<{ version: number; lifted_at: Date | null }[]>`SELECT version, lifted_at FROM library_borrower_block WHERE id = ${input.blockId} FOR UPDATE`;
      if (!row || row.lifted_at) throw new ConflictError("This block has already been lifted.");
      if (row.version !== input.version) throw new ConflictError("Someone else changed this block. Reload and try again.");
      await tx.libraryBorrowerBlock.update({ where: { id: input.blockId }, data: { liftedAt: new Date(), liftedById: ctx.userId, liftReason: input.reason, version: { increment: 1 } } });
      await audit(tx, actorOf(ctx), { action: "library.borrower.unblock", entityType: "LibraryBorrowerBlock", entityId: input.blockId });
    }, LIBRARY_TX);
  } catch (e) {
    mapErrors(e);
  }
}

// ─── For other modules (7C TC clearance) ──────────────────────────────────────────────────────────────────────────

/**
 * Phase 7C clearance (plan §2.1): a student's open loans and unsettled fines (OPEN, or CHARGED with no live fee charge). No authorization — the caller authorized
 * its own operation and shows only counts / amounts. Read-only.
 */
export async function openLoansOfStudentTx(db: Tx | typeof prisma, studentId: string) {
  const [loans, open, charged] = await Promise.all([
    db.libraryLoan.count({ where: { studentId, returnedOn: null } }),
    db.libraryFine.findMany({ where: { loan: { studentId }, status: "OPEN" }, select: { amount: true }, take: 200 }),
    db.libraryFine.findMany({ where: { loan: { studentId }, status: "CHARGED" }, select: { id: true, amount: true }, take: 200 }),
  ]);
  // Review M-3: a CHARGED fine whose charge an invoice cancel removed is owed too (fees can't see it).
  const unbilled = await libraryFinesWithoutLiveChargeTx(db, charged.map((f) => f.id));
  const owed = [...open, ...charged.filter((f) => unbilled.has(f.id))];
  return { openLoans: loans, openFines: owed.length, openFineAmount: moneyString(owed.reduce((a, f) => a.plus(f.amount.toString()), new Decimal(0))) };
}
