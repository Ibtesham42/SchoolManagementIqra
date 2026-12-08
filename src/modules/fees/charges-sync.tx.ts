import type { Tx } from "@/lib/db";
import { audit, type AuditActor } from "@/lib/audit";
import { moneyString, sumMoney } from "@/lib/money";
import { lockSessionShared } from "@/modules/academic/academic.tx";
import { enrollmentSummary } from "@/modules/students/enrollment-reads.tx";
import { planTransportCharges, type TransportWindow } from "./charges-sync.rules";
import { sessionGeneratesInvoices } from "./fee-rules";
import { lockFeeSetup } from "./fees.tx";

export type { TransportWindow } from "./charges-sync.rules";

/**
 * Phase 7A-M4 (ADR-049, O2–O5) — the ONLY writer of TRANSPORT `student_fee_charge` rows.
 *
 * NO AUTHORIZATION HERE: caller-authorized (the transport services hold `transport.assign` / `transport.manage` at ALL
 * and call this inside their own transaction, AFTER their transport locks — plan §2.7: fees never takes transport
 * locks, so taking `lockFeeSetup` last can't deadlock).
 *
 * Reconciles the student's UN-INVOICED transport charges of the session with `windows` (every LIVE / ended allocation
 * window of the student in the session — the caller passes all of them, so one call fully describes the student):
 * - charges on an issued invoice are never read for change, never removed, never re-billed;
 * - mismatched or no-longer-wanted un-invoiced charges are soft-deleted; missing ones created (sourceRef =
 *   allocation id; the partial unique index makes a duplicate impossible);
 * - a closed session (no more invoices) is left untouched;
 * - audit: counts and amounts only (no route / stop text).
 * The charge description on invoices is the category name ("Transport fee", the system head; renameable by the school
 * in fee setup). Deviation from the plan text (same invariant): the caller passes allocation windows, not installment
 * ids — transport never reads fee tables, so fees picks the installments.
 */
const TRANSPORT_NOTE = "Transport";

export interface TransportSyncResult {
  created: number;
  removed: number;
  amountAdded: string;
  amountRemoved: string;
}

export async function syncTransportChargesTx(tx: Tx, actor: AuditActor, input: { studentId: string; academicSessionId: string; windows: readonly TransportWindow[] }, opts: { dryRun?: boolean } = {}): Promise<TransportSyncResult> {
  // Review 7A-M4 L-1: a preview (dryRun) writes nothing, so it doesn't hold the school-wide fee-setup lock (a large fare
  // preview would otherwise block every fee write for up to 60 s). It may race a concurrent write — a preview only;
  // the apply re-plans under the lock.
  if (!opts.dryRun) await lockFeeSetup(tx);
  const none: TransportSyncResult = { created: 0, removed: 0, amountAdded: "0.00", amountRemoved: "0.00" };
  if (!sessionGeneratesInvoices(await lockSessionShared(tx, input.academicSessionId))) return none;
  const [enrollment, installments, invoiced, current] = await Promise.all([
    enrollmentSummary(tx, input.studentId, input.academicSessionId),
    tx.feeInstallment.findMany({ where: { academicSessionId: input.academicSessionId }, orderBy: [{ dueOn: "asc" }, { id: "asc" }], take: 100, select: { id: true, dueOn: true } }),
    tx.feeInvoice.findMany({ where: { studentId: input.studentId, academicSessionId: input.academicSessionId, kind: "INSTALLMENT", deletedAt: null }, take: 100, select: { installmentId: true } }),
    tx.studentFeeCharge.findMany({
      where: { studentId: input.studentId, academicSessionId: input.academicSessionId, source: "TRANSPORT", deletedAt: null, invoiceItem: null },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      take: 500,
      select: { id: true, installmentId: true, sourceRef: true, amount: true },
    }),
  ]);
  // Review 7A-M4 I-1: fail closed — never plan removals / creations on a partial read (bounds far above one school's needs).
  if (installments.length === 100 || invoiced.length === 100 || current.length === 500) throw new Error("Transport charge sync: a bounded read reached its limit; refusing to plan on partial data.");
  const plan = planTransportCharges({
    enrollment,
    installments: installments.map((i) => ({ id: i.id, dueOn: i.dueOn.toISOString().slice(0, 10) })),
    invoicedInstallmentIds: new Set(invoiced.map((i) => i.installmentId).filter((v): v is string => v !== null)),
    windows: input.windows,
    current: current.map((c) => ({ id: c.id, installmentId: c.installmentId, sourceRef: c.sourceRef, amount: c.amount.toString() })),
  });
  if (plan.create.length === 0 && plan.remove.length === 0) return none;
  const result: TransportSyncResult = {
    created: plan.create.length,
    removed: plan.remove.length,
    amountAdded: moneyString(sumMoney(plan.create.map((c) => c.amount))),
    amountRemoved: moneyString(sumMoney(plan.remove.map((c) => c.amount))),
  };
  // Preview (O5 "preview first"): the same plan, nothing written — so the preview equals what is applied.
  if (opts.dryRun) return result;

  if (plan.remove.length) {
    await tx.studentFeeCharge.updateMany({ where: { id: { in: plan.remove.map((c) => c.id) }, source: "TRANSPORT", deletedAt: null, invoiceItem: null }, data: { deletedAt: new Date(), version: { increment: 1 } } });
  }
  if (plan.create.length) {
    const category = await transportCategory(tx);
    await tx.studentFeeCharge.createMany({
      data: plan.create.map((c) => ({ studentId: input.studentId, academicSessionId: input.academicSessionId, installmentId: c.installmentId, categoryId: category.id, amount: c.amount, source: "TRANSPORT" as const, sourceRef: c.allocationId, note: TRANSPORT_NOTE, createdById: actor.userId })),
    });
  }
  await audit(tx, actor, { action: "fee_charge.transport_sync", entityType: "Student", entityId: input.studentId, after: { academicSessionId: input.academicSessionId, ...result } });
  return result;
}

/** The TRANSPORT system head, created on first use (its code is reserved in fee setup — the OPENING_BALANCE precedent). */
async function transportCategory(tx: Tx) {
  return tx.feeCategory.upsert({ where: { code: "TRANSPORT" }, update: {}, create: { code: "TRANSPORT", name: "Transport fee", nameKey: "transport fee (system)", kind: "TRANSPORT", appliesTo: "ALL" }, select: { id: true } });
}
