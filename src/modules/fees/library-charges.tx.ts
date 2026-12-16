import type { prisma, Tx } from "@/lib/db";
import { audit, type AuditActor } from "@/lib/audit";
import { ConflictError } from "@/lib/errors";
import { moneyString } from "@/lib/money";
import { lockSessionShared } from "@/modules/academic/academic.tx";
import { enrollmentSummary } from "@/modules/students/enrollment-reads.tx";
import { billableInstallments, sessionGeneratesInvoices } from "./fee-rules";
import { lockFeeSetup } from "./fees.tx";

/**
 * Phase 7B-M4 (O12, O13; PHASE_7_PLAN §2.7) — the ONLY writer of LIBRARY `student_fee_charge` rows. One live charge per
 * library fine (partial unique `student_fee_charge_library_fine_key`; `source_ref` = fine id). The database guards
 * (migration 20261210000100) re-check every write: same student, same amount, fine OPEN or CHARGED.
 *
 * NO AUTHORIZATION HERE: the library service authorized `library.issue` / `library.manage` at ALL and calls these inside
 * its own transaction. Lock order: `lockFeeSetup` → fine row → charge rows. A fine inserted in the same transaction is
 * invisible to others, so the desk may insert it first (plan §2.7). For an EXISTING fine the caller takes
 * `lockFeeSetup` (via `lockLibraryChargesTx`) BEFORE it locks the fine row.
 *
 * Invoices are never touched: a charge already on an invoice is never removed or moved here.
 */
export type LibraryFineKindForFees = "OVERDUE" | "LOST" | "DAMAGED";

export const LIBRARY_CHARGE_NOTE: Record<LibraryFineKindForFees, string> = { OVERDUE: "Library fine (late return)", LOST: "Library: lost book", DAMAGED: "Library: damaged book" };

/** Take the fee-setup lock first (re-entrant within the transaction). */
export const lockLibraryChargesTx = (tx: Tx) => lockFeeSetup(tx);

/** The LIBRARY system head, created on first use (code reserved in fee setup — the TRANSPORT precedent). */
async function libraryCategory(tx: Tx) {
  return tx.feeCategory.upsert({ where: { code: "LIBRARY" }, update: {}, create: { code: "LIBRARY", name: "Library charges", nameKey: "library charges (system)", kind: "OTHER", appliesTo: "ALL" }, select: { id: true } });
}

/** The first billable installment of the session with no live invoice for this student, or null. */
async function nextOpenInstallmentTx(tx: Tx, studentId: string, academicSessionId: string): Promise<string | null> {
  if (!sessionGeneratesInvoices(await lockSessionShared(tx, academicSessionId))) return null;
  const enrollment = await enrollmentSummary(tx, studentId, academicSessionId);
  if (!enrollment) return null;
  const [installments, invoiced] = await Promise.all([
    tx.feeInstallment.findMany({ where: { academicSessionId }, orderBy: [{ dueOn: "asc" }, { id: "asc" }], take: 100, select: { id: true, dueOn: true } }),
    tx.feeInvoice.findMany({ where: { studentId, academicSessionId, kind: "INSTALLMENT", deletedAt: null }, take: 100, select: { installmentId: true } }),
  ]);
  const taken = new Set(invoiced.map((i) => i.installmentId).filter((v): v is string => v !== null));
  const billable = billableInstallments(enrollment, installments.map((i) => ({ id: i.id, dueOn: i.dueOn.toISOString().slice(0, 10) })));
  return billable.find((i) => !taken.has(i.id))?.id ?? null;
}

export interface PostResult {
  posted: boolean;
  /** false when the fine already had its live charge (nothing written). */
  created: boolean;
  chargeId: string | null;
  academicSessionId: string | null;
  installmentId: string | null;
}

/**
 * Posts a student fine as a LIBRARY charge on the next un-invoiced installment (O12), trying `sessionIds` in order (the
 * loan's session, then the current one). Returns posted:false when there is no such installment — the fine then stays
 * as it is (OPEN, or CHARGED awaiting re-posting after an invoice cancel) and the library shows it.
 * Idempotent: a fine that already has a live charge is reported as posted (no second charge).
 */
export async function postLibraryFineTx(tx: Tx, actor: AuditActor, input: { fineId: string; note: string; studentId: string; amount: string; sessionIds: readonly string[] }): Promise<PostResult> {
  await lockFeeSetup(tx);
  const live = await tx.studentFeeCharge.findFirst({ where: { source: "LIBRARY", sourceRef: input.fineId, deletedAt: null }, select: { id: true, academicSessionId: true, installmentId: true } });
  if (live) return { posted: true, created: false, chargeId: live.id, academicSessionId: live.academicSessionId, installmentId: live.installmentId };
  for (const academicSessionId of [...new Set(input.sessionIds)]) {
    const installmentId = await nextOpenInstallmentTx(tx, input.studentId, academicSessionId);
    if (!installmentId) continue;
    const category = await libraryCategory(tx);
    const charge = await tx.studentFeeCharge.create({
      data: { studentId: input.studentId, academicSessionId, installmentId, categoryId: category.id, amount: input.amount, source: "LIBRARY", sourceRef: input.fineId, note: input.note, createdById: actor.userId },
      select: { id: true },
    });
    await audit(tx, actor, { action: "fee_charge.library_post", entityType: "StudentFeeCharge", entityId: charge.id, after: { studentId: input.studentId, academicSessionId, installmentId, fineId: input.fineId, amount: moneyString(input.amount) } });
    return { posted: true, created: true, chargeId: charge.id, academicSessionId, installmentId };
  }
  return { posted: false, created: false, chargeId: null, academicSessionId: null, installmentId: null };
}

/**
 * Soft-deletes the fine's live LIBRARY charge before a waiver. Refused when that charge is already on an invoice
 * (O12: waive before invoicing only — the fee office cancels the invoice or gives a concession instead).
 * Returns true when a charge was removed.
 */
export async function removeLibraryChargeTx(tx: Tx, actor: AuditActor, fineId: string): Promise<boolean> {
  await lockFeeSetup(tx);
  const live = await tx.studentFeeCharge.findFirst({ where: { source: "LIBRARY", sourceRef: fineId, deletedAt: null }, select: { id: true, amount: true, studentId: true, invoiceItem: { select: { id: true } } } });
  if (!live) return false;
  if (live.invoiceItem) throw new ConflictError("This fine is already on a fee invoice, so it can't be waived here. The fee office can cancel the invoice or give a concession.");
  await tx.studentFeeCharge.update({ where: { id: live.id }, data: { deletedAt: new Date(), version: { increment: 1 } } });
  await audit(tx, actor, { action: "fee_charge.library_remove", entityType: "StudentFeeCharge", entityId: live.id, before: { studentId: live.studentId, fineId, amount: moneyString(live.amount.toString()) } });
  return true;
}

export type LibraryChargeState = { live: boolean; invoiceNo: string | null; invoiceStatus: string | null };

/** Read-only: for each fine, whether it has a live charge and the invoice it sits on (if any). */
export async function libraryChargeStatesTx(db: Tx | typeof prisma, fineIds: readonly string[]): Promise<Map<string, LibraryChargeState>> {
  const out = new Map<string, LibraryChargeState>();
  for (let i = 0; i < fineIds.length; i += 1000) {
    const rows = await db.studentFeeCharge.findMany({
      where: { source: "LIBRARY", sourceRef: { in: fineIds.slice(i, i + 1000) }, deletedAt: null },
      select: { sourceRef: true, invoiceItem: { select: { invoice: { select: { invoiceNo: true, status: true } } } } },
    });
    for (const r of rows) if (r.sourceRef) out.set(r.sourceRef, { live: true, invoiceNo: r.invoiceItem?.invoice.invoiceNo ?? null, invoiceStatus: r.invoiceItem?.invoice.status ?? null });
  }
  return out;
}

/**
 * Reconciliation (7B-M4, review M-1 / M-3): of the given fine ids, those with NO live LIBRARY charge. The library passes
 * its CHARGED fines (it owns their status), so a waived fine never shows up here and fees never reads library tables.
 */
export async function libraryFinesWithoutLiveChargeTx(db: Tx | typeof prisma, fineIds: readonly string[]): Promise<Set<string>> {
  const out = new Set<string>();
  for (let i = 0; i < fineIds.length; i += 1000) {
    const ids = fineIds.slice(i, i + 1000);
    const rows = await db.$queryRaw<{ id: string }[]>`
      SELECT f.id FROM unnest(${ids}::text[]) AS f(id)
       WHERE NOT EXISTS (SELECT 1 FROM student_fee_charge c WHERE c.source = 'LIBRARY' AND c.source_ref = f.id AND c.deleted_at IS NULL)`;
    for (const r of rows) out.add(r.id);
  }
  return out;
}
