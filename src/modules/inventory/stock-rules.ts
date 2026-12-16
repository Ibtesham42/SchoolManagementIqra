/**
 * Pure inventory rules (PHASE_7_PLAN §5 migration H, O16–O19, ADR-053). Count-only whole units; the movement ledger is
 * append-only and corrections are REVERSALs. Unit-tested in tests/unit/stock-rules.test.ts.
 */
export const MOVEMENT_KINDS = ["RECEIPT", "ISSUE", "TRANSFER_OUT", "TRANSFER_IN", "ADJUSTMENT", "WRITE_OFF", "REVERSAL"] as const;
export type MovementKind = (typeof MOVEMENT_KINDS)[number];

/** +1 / −1 for kinds with a fixed direction (mirrors CHECK inventory_movement_sign); null = either way. */
export const MOVEMENT_SIGN: Record<MovementKind, 1 | -1 | null> = { RECEIPT: 1, TRANSFER_IN: 1, ISSUE: -1, TRANSFER_OUT: -1, WRITE_OFF: -1, ADJUSTMENT: null, REVERSAL: null };

export const MOVEMENT_LABEL: Record<MovementKind, string> = {
  RECEIPT: "Received",
  ISSUE: "Issued",
  TRANSFER_OUT: "Transferred out",
  TRANSFER_IN: "Transferred in",
  ADJUSTMENT: "Count adjustment",
  WRITE_OFF: "Written off",
  REVERSAL: "Reversal",
};

/** Signed delta for a positive entered quantity. ADJUSTMENT / REVERSAL take an already-signed delta. */
export function signedDelta(kind: MovementKind, quantity: number): number {
  const sign = MOVEMENT_SIGN[kind];
  if (!Number.isInteger(quantity) || quantity === 0) throw new Error("Quantity must be a non-zero whole number");
  if (sign === null) return quantity;
  if (quantity < 0) throw new Error("Enter a positive quantity");
  return sign * quantity;
}

/** New on-hand after a delta, or a user-facing problem when it would go below zero (the CHECK backs this). */
export function applyDelta(onHand: number, delta: number, unit = "units"): { next: number } | { problem: string } {
  const next = onHand + delta;
  if (next < 0) return { problem: `Only ${onHand} ${unit} in stock here.` };
  return { next };
}

/** A count adjustment: the delta that brings `onHand` to the counted quantity (null when nothing changes). */
export function adjustmentDelta(onHand: number, counted: number): number | null {
  if (!Number.isInteger(counted) || counted < 0) throw new Error("Counted quantity must be a whole number ≥ 0");
  return counted === onHand ? null : counted - onHand;
}

/** Can this movement be reversed? Never a reversal itself; never twice (reverses_id is unique). */
export function reversalProblem(m: { kind: MovementKind; reversedById: string | null }): string | null {
  if (m.kind === "REVERSAL") return "A reversal can't itself be reversed. Record a new movement instead.";
  if (m.reversedById) return "This movement has already been reversed.";
  return null;
}

/** Stock rows are locked in (item, location) order so concurrent movements never deadlock (§2.7). */
export function lockOrder<T extends { itemId: string; locationId: string }>(rows: readonly T[]): T[] {
  return [...rows].sort((a, b) => (a.itemId === b.itemId ? (a.locationId < b.locationId ? -1 : a.locationId > b.locationId ? 1 : 0) : a.itemId < b.itemId ? -1 : 1));
}

/** Low stock: at or below the reorder level (no level = never low). */
export function isLowStock(total: number, reorderLevel: number | null): boolean {
  return reorderLevel !== null && total <= reorderLevel;
}

/** Case- and space-insensitive key for unique names (categories, locations, vendors, items). */
export function nameKey(name: string): string {
  return name.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
}

// ───────────────────────────── Assets ─────────────────────────────

export const ASSET_STATUSES = ["IN_STORE", "IN_USE", "UNDER_REPAIR", "LOST", "DISPOSED"] as const;
export type AssetStatusName = (typeof ASSET_STATUSES)[number];
export const ASSET_STATUS_LABEL: Record<AssetStatusName, string> = { IN_STORE: "In store", IN_USE: "In use", UNDER_REPAIR: "Under repair", LOST: "Lost", DISPOSED: "Disposed" };

/** Manual status changes: anything but DISPOSED (only an approved disposal), and DISPOSED is final. */
export function assetStatusProblem(from: AssetStatusName, to: AssetStatusName): string | null {
  if (from === "DISPOSED") return "A disposed asset can't change.";
  if (to === "DISPOSED") return "Propose a disposal instead; it needs approval.";
  if (from === to) return "The asset already has that status.";
  return null;
}

/** O18: the decider is never the proposer (Super Admin included; CHECK asset_disposal_maker_checker). */
export function disposalDecisionProblem(proposedById: string | null, deciderId: string): string | null {
  if (proposedById === null) return "The proposer of this disposal is no longer on record; propose it again.";
  return proposedById === deciderId ? "Someone other than the proposer must decide this disposal." : null;
}

/** Legacy asset tags are kept verbatim (O19) but canonicalised: trimmed, upper-case, 1–30 of A–Z 0–9 / - . _ */
export function canonicalAssetTag(raw: string): string | null {
  const t = raw.normalize("NFKC").trim().toUpperCase();
  return /^[A-Z0-9][A-Z0-9/._-]{0,29}$/.test(t) ? t : null;
}

export const ASSET_TAG_SEQUENCE = "asset_tag";
