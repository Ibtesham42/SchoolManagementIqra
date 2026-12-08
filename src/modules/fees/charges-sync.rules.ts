import { toMoney } from "@/lib/money";
import { billableInstallments, type BillableEnrollment, type InstallmentRef } from "./fee-rules";

/**
 * Phase 7A-M4 — pure plan for TRANSPORT charges (PHASE_7_PLAN §2.2, ADR-049, O2–O5). No I/O — unit tested.
 *
 * - A window is one transport allocation: [startOn, endOn ?? open] and the amount per installment (O3: the slab's
 *   amount, or its one-way amount for PICKUP / DROP — decided by transport).
 * - An installment is charged for a window when its due date lies inside the window (inclusive, no proration — O4),
 *   the enrollment is billed for it (`billableInstallments`: joiners, leavers, promoted / detained), and the student's
 *   invoice for that installment is not issued yet.
 * - Only un-invoiced TRANSPORT charges are ever compared, kept or removed: charges on an issued invoice are never
 *   passed in, so they can't be touched (O4 / O5: invoiced installments never change).
 * - Each installment is billed by at most one window (the covering one that started last; pass windows oldest first).
 * - Re-running with the same input changes nothing (keep when installment + allocation + amount match).
 */
export interface TransportWindow {
  allocationId: string;
  startOn: string;
  endOn: string | null;
  /** Per installment, decimal string; "0" / "0.00" charges nothing. */
  amount: string;
}

export interface CurrentTransportCharge {
  id: string;
  installmentId: string;
  sourceRef: string | null;
  amount: string;
}

export interface TransportChargePlan {
  create: { installmentId: string; allocationId: string; amount: string }[];
  remove: CurrentTransportCharge[];
  keep: CurrentTransportCharge[];
}

export function planTransportCharges(input: {
  enrollment: BillableEnrollment | null;
  installments: readonly InstallmentRef[];
  invoicedInstallmentIds: ReadonlySet<string>;
  windows: readonly TransportWindow[];
  current: readonly CurrentTransportCharge[];
}): TransportChargePlan {
  const wanted = new Map<string, { installmentId: string; allocationId: string; amount: string }>();
  if (input.enrollment) {
    const billable = billableInstallments(input.enrollment, input.installments).filter((i) => !input.invoicedInstallmentIds.has(i.id));
    for (const i of billable) {
      // At most one window per installment: the covering window that started last (ties → the later one in the list,
      // i.e. the newer allocation). A change on the day an allocation started never bills the installment twice.
      let pick: TransportWindow | null = null;
      for (const w of input.windows) {
        if (i.dueOn < w.startOn || (w.endOn !== null && i.dueOn > w.endOn)) continue;
        if (!pick || w.startOn >= pick.startOn) pick = w;
      }
      if (!pick) continue;
      const amount = toMoney(pick.amount);
      if (amount.lte(0)) continue;
      wanted.set(`${i.id}|${pick.allocationId}`, { installmentId: i.id, allocationId: pick.allocationId, amount: amount.toFixed(2) });
    }
  }
  const keep: CurrentTransportCharge[] = [];
  const remove: CurrentTransportCharge[] = [];
  const kept = new Set<string>();
  for (const c of input.current) {
    const key = `${c.installmentId}|${c.sourceRef ?? ""}`;
    const w = wanted.get(key);
    if (w && !kept.has(key) && toMoney(c.amount).eq(w.amount)) {
      keep.push(c);
      kept.add(key);
    } else remove.push(c);
  }
  const create = [...wanted.entries()].filter(([k]) => !kept.has(k)).map(([, v]) => v);
  return { create, remove, keep };
}
