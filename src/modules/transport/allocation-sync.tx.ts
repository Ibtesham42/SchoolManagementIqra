import type { Tx } from "@/lib/db";
import type { AuditActor } from "@/lib/audit";
import { syncTransportChargesTx, type TransportSyncResult, type TransportWindow } from "@/modules/fees/charges-sync.tx";
import { lockFeeSetup } from "@/modules/fees/fees.tx";
import { fareFor } from "./transport-rules";

/**
 * Phase 7A-M4 — the bridge from allocations to the fees-owned charge sync (ADR-049). NO AUTHORIZATION HERE: the
 * calling transport service authorized `transport.assign` / `transport.manage` and holds its transport locks; the
 * sync takes `lockFeeSetup` after them (plan §2.7).
 *
 * Every allocation of the student in the session (LIVE and ENDED, oldest first) becomes one billing window at the
 * CURRENT fare of its stop's slab (O5: a fare change re-prices un-invoiced installments). `slabOverride` lets a fare
 * preview price the windows with the proposed amounts.
 */
export type SlabAmounts = { amount: string; oneWayAmount: string | null };

const iso = (d: Date) => d.toISOString().slice(0, 10);

export async function studentWindowsTx(tx: Tx, studentId: string, academicSessionId: string, slabOverride?: ReadonlyMap<string, SlabAmounts>): Promise<TransportWindow[]> {
  const rows = await tx.studentTransport.findMany({
    where: { studentId, academicSessionId },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    take: 200,
    select: { id: true, mode: true, startOn: true, endOn: true, stop: { select: { fareSlab: { select: { id: true, amount: true, oneWayAmount: true } } } } },
  });
  return rows.map((r) => {
    const slab = slabOverride?.get(r.stop.fareSlab.id) ?? { amount: r.stop.fareSlab.amount.toString(), oneWayAmount: r.stop.fareSlab.oneWayAmount?.toString() ?? null };
    return { allocationId: r.id, startOn: iso(r.startOn), endOn: r.endOn ? iso(r.endOn) : null, amount: fareFor(r.mode, slab).toFixed(2) };
  });
}

export async function resyncStudentChargesTx(
  tx: Tx,
  actor: AuditActor,
  studentId: string,
  academicSessionId: string,
  opts: { dryRun?: boolean; slabOverride?: ReadonlyMap<string, SlabAmounts> } = {},
): Promise<TransportSyncResult> {
  // Review 7A-M4 L-3: take the fee-setup lock BEFORE reading the windows (fares), so a fare / stop change that is
  // re-pricing this student commits first and its new amounts are what we read. Still last among the transport locks
  // (plan §2.7); re-entrant (the sync takes it again). A preview (dryRun) stays lock-free (L-1).
  if (!opts.dryRun) await lockFeeSetup(tx);
  const windows = await studentWindowsTx(tx, studentId, academicSessionId, opts.slabOverride);
  return syncTransportChargesTx(tx, actor, { studentId, academicSessionId, windows }, { dryRun: opts.dryRun });
}
