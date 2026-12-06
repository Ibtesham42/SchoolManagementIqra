import Decimal from "decimal.js";

/**
 * Phase 7A-M1 — pure transport rules (PHASE_7_PLAN.md §2.2, §2.4; O3, O4, O6, O7, O8). No I/O: unit-tested truth
 * tables. Dates are school-local calendar dates "YYYY-MM-DD" (the caller supplies "today" in the school time zone).
 */

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const assertIso = (d: string) => {
  if (!ISO_DATE.test(d)) throw new Error(`not an ISO date: ${d}`);
};

/** Whole days from `from` to `to` (negative when `to` is earlier). Calendar dates, no time zone involved. */
export function daysBetween(from: string, to: string): number {
  assertIso(from);
  assertIso(to);
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

// ─── Canonical identifiers ────────────────────────────────────────────────────────────────────────────────────────

/**
 * Vehicle registration number in canonical form: upper case, letters and digits only ("ka-01 ab 1234" → "KA01AB1234").
 * The school types it as printed; spaces, hyphens, dots and slashes are dropped. 4–15 characters (DB CHECK).
 * Returns null when nothing valid remains. Deliberately no state-format check: older, BH-series and temporary
 * registrations differ, and the RC is the source of truth.
 */
export function canonicalRegistration(input: string): string | null {
  const c = input.normalize("NFKC").toUpperCase().replace(/[\s\-./]/g, "");
  return /^[A-Z0-9]{4,15}$/.test(c) ? c : null;
}

/** Driving-licence number in canonical form (same normalisation), 6–20 characters (DB CHECK). */
export function canonicalLicence(input: string): string | null {
  const c = input.normalize("NFKC").toUpperCase().replace(/[\s\-./]/g, "");
  return /^[A-Z0-9]{6,20}$/.test(c) ? c : null;
}

/** Licence numbers are personal data (O8): shown in full only to transport.manage; everyone else sees the last 4. */
export function maskLicence(licenceNo: string): string {
  return licenceNo.length <= 4 ? "••••" : `${"•".repeat(Math.min(licenceNo.length - 4, 8))}${licenceNo.slice(-4)}`;
}

/** Case-insensitive uniqueness key for names (fare slabs): whitespace collapsed, lower case. */
export function nameKeyOf(name: string): string {
  return name.trim().replace(/\s+/g, " ").toLowerCase();
}

/** Route codes: upper case, letters / digits / hyphens, 1–20 characters ("r 1" → "R1"). Null when invalid. */
export function canonicalRouteCode(input: string): string | null {
  const c = input.trim().toUpperCase().replace(/\s+/g, "");
  return /^[A-Z0-9][A-Z0-9-]{0,19}$/.test(c) ? c : null;
}

// ─── Expiry (O7, O8) ──────────────────────────────────────────────────────────────────────────────────────────────

export type ExpiryState = "NO_EXPIRY" | "VALID" | "EXPIRING" | "EXPIRED";

/** Alert thresholds in days before expiry — a product default (O7: 30 / 7 / 0), editable in settings. */
export const DEFAULT_ALERT_DAYS: readonly number[] = [30, 7, 0];

/**
 * The expiry state of a document or licence on `today`. EXPIRING = within the largest threshold (inclusive; 0 days
 * left = "expires today"). EXPIRED = the expiry date has passed.
 */
export function expiryState(expiresOn: string | null, today: string, alertDays: readonly number[] = DEFAULT_ALERT_DAYS): { state: ExpiryState; daysLeft: number | null } {
  if (expiresOn === null) return { state: "NO_EXPIRY", daysLeft: null };
  const daysLeft = daysBetween(today, expiresOn);
  if (daysLeft < 0) return { state: "EXPIRED", daysLeft };
  const window = alertDays.length ? Math.max(...alertDays) : 0;
  return { state: daysLeft <= window ? "EXPIRING" : "VALID", daysLeft };
}

/**
 * The alert threshold a document has reached on `today`: the smallest configured threshold ≥ days left (so one alert
 * per threshold — the dedupe key carries it). Expired documents report the smallest threshold. Null = no alert yet.
 */
export function reachedThreshold(daysLeft: number | null, alertDays: readonly number[] = DEFAULT_ALERT_DAYS): number | null {
  if (daysLeft === null || alertDays.length === 0) return null;
  const sorted = [...alertDays].sort((a, b) => a - b);
  if (daysLeft < 0) return sorted[0];
  return sorted.find((t) => daysLeft <= t) ?? null;
}

// ─── Fares and billing (O3, O4, ADR-049) ──────────────────────────────────────────────────────────────────────────

export type TransportMode = "BOTH" | "PICKUP" | "DROP";
export type Direction = "PICKUP" | "DROP";

/** The amount billed per installment for a mode: BOTH = the slab amount; one way = `oneWayAmount`, or the amount. */
export function fareFor(mode: TransportMode, slab: { amount: Decimal.Value; oneWayAmount: Decimal.Value | null }): Decimal {
  const v = mode === "BOTH" || slab.oneWayAmount === null ? slab.amount : slab.oneWayAmount;
  return new Decimal(v).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
}

/**
 * The installments an allocation bills (O4, no proration): those whose due date falls inside [startOn, endOn ?? the
 * session's end], inclusive, and whose invoice is not issued yet. Invoiced installments are never billed again or
 * credited — exceptions go through a MANUAL charge or a concession by fee staff.
 */
export function billableInstallmentIds(
  installments: readonly { id: string; dueOn: string; invoiced: boolean }[],
  window: { startOn: string; endOn: string | null },
  sessionEndOn: string,
): string[] {
  const last = window.endOn ?? sessionEndOn;
  if (daysBetween(window.startOn, last) < 0) return [];
  return installments.filter((i) => !i.invoiced && daysBetween(window.startOn, i.dueOn) >= 0 && daysBetween(i.dueOn, last) >= 0).map((i) => i.id);
}

// ─── Seats (O6) ───────────────────────────────────────────────────────────────────────────────────────────────────

/** The directions an allocation occupies a seat in. */
export function directionsOf(mode: TransportMode): Direction[] {
  return mode === "BOTH" ? ["PICKUP", "DROP"] : [mode];
}

/**
 * A route's seat limit per direction: the vehicle's seats, or the route's lower cap (never higher — O6). A route with
 * no vehicle has no seats (allocation is refused until a vehicle is assigned).
 */
export function seatLimit(vehicleSeats: number | null, seatCap: number | null): number {
  if (vehicleSeats === null) return 0;
  return seatCap === null ? vehicleSeats : Math.min(seatCap, vehicleSeats);
}

/** Seats taken per direction by the given (LIVE, enrollment ACTIVE) allocations. */
export function seatsTaken(allocations: readonly { mode: TransportMode }[]): Record<Direction, number> {
  const out: Record<Direction, number> = { PICKUP: 0, DROP: 0 };
  for (const a of allocations) for (const d of directionsOf(a.mode)) out[d] += 1;
  return out;
}

/** The directions that have no seat left for a new allocation of `mode` (empty = it fits). Hard block, no override. */
export function fullDirections(limit: number, taken: Record<Direction, number>, mode: TransportMode): Direction[] {
  return directionsOf(mode).filter((d) => taken[d] + 1 > limit);
}

/** A seat cap may only lower the vehicle's seats (O6). */
export function seatCapProblem(seatCap: number | null, vehicleSeats: number | null): string | null {
  if (seatCap === null || vehicleSeats === null) return null;
  return seatCap > vehicleSeats ? `The seat limit can't be more than the vehicle's ${vehicleSeats} seats.` : null;
}
