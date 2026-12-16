import { prisma, type Tx } from "@/lib/db";
import { audit, type AuditActor } from "@/lib/audit";
import { isTransactionBusy } from "@/lib/db-errors";
import { ConflictError, NotFoundError, ServiceBusyError } from "@/lib/errors";
import type { AuthContext } from "@/lib/rbac/authorize";
import { LIBRARY_CHARGE_NOTE, libraryChargeStatesTx, libraryFinesWithoutLiveChargeTx, lockLibraryChargesTx, postLibraryFineTx, removeLibraryChargeTx } from "@/modules/fees/library-charges.tx";
import { readLibraryDeskTx } from "@/modules/settings/settings.service";
import { borrowerLabels } from "./desk.service";
import { assertDeskRead, assertLibraryIssue, assertLibraryManage } from "./library.policy";
import type { FineFilter, FineRefInput, SettleFineInput, WaiveFineInput } from "./library.schemas";
import { setLockTimeout } from "./library.tx";

/** Desk and fine writes re-sync fee charges (fees lock + several statements): 30 s like fee collection's budget, not the 15 s default (Test-branch latency, KI-113 / KI-118). */
const LIBRARY_TX = { timeout: 30_000 } as const;

/**
 * Phase 7B-M4 — fines register (O11–O13). Student fines go to fees as LIBRARY charges (fees/library-charges.tx, the only
 * writer); staff fines are SETTLED at the desk with a note (O11). Waiver by `library.manage` before invoicing only (O12;
 * the database refuses a waiver while a charge sits on an invoice that is not cancelled). Amounts are audited; free-text
 * reasons / notes stay on the row only.
 * Lock order (plan §2.7): lockFeeSetup → fine row FOR UPDATE → charges.
 */
const actorOf = (ctx: AuthContext): AuditActor => ({ userId: ctx.userId, label: ctx.username, ipHash: ctx.ipHash, requestId: ctx.requestId });
const PAGE_SIZE = 25;
const busy = (e: unknown): never => {
  if (isTransactionBusy(e)) throw new ServiceBusyError();
  throw e;
};

export async function listFines(ctx: AuthContext, filter: FineFilter) {
  assertDeskRead(ctx);
  const { ids: orphanIds, truncated } = filter.status === "ATTENTION" ? await chargedFinesToRepostTx() : { ids: [] as string[], truncated: false };
  const where =
    filter.status === "ATTENTION"
      ? { OR: [{ status: "OPEN" as const }, { status: "CHARGED" as const, id: { in: orphanIds } }] }
      : filter.status === ""
        ? {}
        : { status: filter.status };
  const [total, rows] = await Promise.all([
    prisma.libraryFine.count({ where }),
    prisma.libraryFine.findMany({
      where,
      orderBy: [{ createdAt: "desc" }, { id: "asc" }],
      skip: (filter.page - 1) * PAGE_SIZE,
      take: PAGE_SIZE,
      select: {
        id: true, kind: true, amount: true, status: true, version: true, createdAt: true, waivedAt: true,
        loan: { select: { borrowerKind: true, studentId: true, employeeId: true, dueOn: true, returnedOn: true, copy: { select: { accessionNo: true } } } },
      },
    }),
  ]);
  const [labels, charges] = await Promise.all([borrowerLabels(rows.map((r) => r.loan)), libraryChargeStatesTx(prisma, rows.map((r) => r.id))]);
  return {
    truncated,
    total,
    page: filter.page,
    pageSize: PAGE_SIZE,
    rows: rows.map((r) => {
      const c = charges.get(r.id);
      const borrowerId = (r.loan.studentId ?? r.loan.employeeId)!;
      return {
        id: r.id,
        version: r.version,
        kind: r.kind,
        amount: r.amount.toFixed(2),
        status: r.status,
        createdAt: r.createdAt.toISOString(),
        accessionNo: r.loan.copy.accessionNo,
        borrowerKind: r.loan.borrowerKind,
        borrowerId,
        borrower: labels.get(borrowerId) ?? { code: "—", name: "(record removed)" },
        invoiceNo: c?.invoiceNo ?? null,
        invoiceStatus: c?.invoiceStatus ?? null,
        /** OPEN student fine, or CHARGED whose charge was removed by an invoice cancel: post it to fees. */
        needsPosting: r.loan.borrowerKind === "STUDENT" && (r.status === "OPEN" || (r.status === "CHARGED" && !c)),
        canWaive: r.status === "OPEN" || (r.status === "CHARGED" && !c?.invoiceNo),
        canSettle: r.status === "OPEN" && r.loan.borrowerKind === "EMPLOYEE",
      };
    }),
  };
}

const SCAN_BATCH = 1000;
const SCAN_MAX = 20_000;

/**
 * Review M-1: CHARGED student fines with no live fee charge (an invoice cancel found no installment to move it to).
 * Scans CHARGED fines by id in batches (bounded at 20,000; `truncated` is shown on the page if ever reached).
 */
export async function chargedFinesToRepostTx(db: Tx | typeof prisma = prisma, where: { studentId?: string } = {}): Promise<{ ids: string[]; truncated: boolean }> {
  const ids: string[] = [];
  let cursor: string | undefined;
  for (let scanned = 0; scanned < SCAN_MAX; scanned += SCAN_BATCH) {
    const batch = await db.libraryFine.findMany({
      where: { status: "CHARGED", loan: { borrowerKind: "STUDENT", ...(where.studentId ? { studentId: where.studentId } : {}) } },
      orderBy: { id: "asc" },
      take: SCAN_BATCH,
      ...(cursor ? { skip: 1, cursor: { id: cursor } } : {}),
      select: { id: true },
    });
    if (batch.length === 0) return { ids, truncated: false };
    const missing = await libraryFinesWithoutLiveChargeTx(db, batch.map((b) => b.id));
    ids.push(...batch.filter((b) => missing.has(b.id)).map((b) => b.id));
    if (batch.length < SCAN_BATCH) return { ids, truncated: false };
    cursor = batch.at(-1)!.id;
  }
  return { ids, truncated: true };
}

type LockedFine = { id: string; kind: "OVERDUE" | "LOST" | "DAMAGED"; amount: string; status: string; version: number; borrower_kind: string; student_id: string | null; academic_session_id: string };

async function lockFineTx(tx: Tx, fineId: string, version: number): Promise<LockedFine> {
  await setLockTimeout(tx);
  await lockLibraryChargesTx(tx); // lockFeeSetup BEFORE the fine row (plan §2.7)
  const [f] = await tx.$queryRaw<LockedFine[]>`
    SELECT f.id, f.kind::text AS kind, f.amount::text AS amount, f.status::text AS status, f.version, l.borrower_kind::text AS borrower_kind, l.student_id, l.academic_session_id
      FROM library_fine f JOIN library_loan l ON l.id = f.loan_id WHERE f.id = ${fineId} FOR UPDATE OF f`;
  if (!f) throw new NotFoundError("Fine not found.");
  if (f.version !== version) throw new ConflictError("Someone else changed this fine. Reload and try again.");
  return f;
}

/** Posts an OPEN student fine (or a CHARGED one whose charge an invoice cancel removed) to the next un-invoiced installment. */
export async function postFine(ctx: AuthContext, input: FineRefInput) {
  assertLibraryIssue(ctx);
  try {
    return await prisma.$transaction(async (tx) => {
      const f = await lockFineTx(tx, input.fineId, input.version);
      if (f.borrower_kind !== "STUDENT") throw new ConflictError("Staff fines are settled at the desk, not posted to fees.");
      if (f.status !== "OPEN" && f.status !== "CHARGED") throw new ConflictError("This fine is closed.");
      const desk = await readLibraryDeskTx(tx);
      const r = await postLibraryFineTx(tx, actorOf(ctx), { fineId: f.id, note: LIBRARY_CHARGE_NOTE[f.kind], studentId: f.student_id!, amount: f.amount, sessionIds: [f.academic_session_id, ...(desk.currentSessionId ? [desk.currentSessionId] : [])] });
      if (!r.posted) throw new ConflictError("There is no un-invoiced fee installment for this student now. The fine stays in this register under Needs attention (and in TC clearance).");
      if (!r.created) throw new ConflictError("This fine is already on the student's fees.");
      if (f.status === "OPEN") await tx.libraryFine.update({ where: { id: f.id }, data: { status: "CHARGED", version: { increment: 1 } } });
      await audit(tx, actorOf(ctx), { action: "library.fine.post", entityType: "LibraryFine", entityId: f.id, after: { amount: f.amount, installmentId: r.installmentId } });
      return r;
    }, LIBRARY_TX);
  } catch (e) {
    return busy(e);
  }
}

/** Waiver (library.manage) with a reason, before invoicing only (O12). Removes the un-invoiced charge first. */
export async function waiveFine(ctx: AuthContext, input: WaiveFineInput) {
  assertLibraryManage(ctx);
  try {
    await prisma.$transaction(async (tx) => {
      const f = await lockFineTx(tx, input.fineId, input.version);
      if (f.status !== "OPEN" && f.status !== "CHARGED") throw new ConflictError("This fine is already closed.");
      const removed = await removeLibraryChargeTx(tx, actorOf(ctx), f.id);
      await tx.libraryFine.update({ where: { id: f.id }, data: { status: "WAIVED", waivedAt: new Date(), waivedById: ctx.userId, waiveReason: input.reason, version: { increment: 1 } } });
      await audit(tx, actorOf(ctx), { action: "library.fine.waive", entityType: "LibraryFine", entityId: f.id, before: { status: f.status, amount: f.amount }, after: { status: "WAIVED", chargeRemoved: removed } });
    }, LIBRARY_TX);
  } catch (e) {
    busy(e);
  }
}

/** Staff fine settled at the desk (O11), with a note (e.g. "paid in cash, receipt book 12/34"). */
export async function settleFine(ctx: AuthContext, input: SettleFineInput) {
  assertLibraryIssue(ctx);
  try {
    await prisma.$transaction(async (tx) => {
      const f = await lockFineTx(tx, input.fineId, input.version);
      if (f.borrower_kind !== "EMPLOYEE") throw new ConflictError("Student fines are collected through fees.");
      if (f.status !== "OPEN") throw new ConflictError("This fine is already closed.");
      await tx.libraryFine.update({ where: { id: f.id }, data: { status: "SETTLED", settledNote: input.note, version: { increment: 1 } } });
      await audit(tx, actorOf(ctx), { action: "library.fine.settle", entityType: "LibraryFine", entityId: f.id, before: { status: "OPEN", amount: f.amount }, after: { status: "SETTLED" } });
    }, LIBRARY_TX);
  } catch (e) {
    busy(e);
  }
}
