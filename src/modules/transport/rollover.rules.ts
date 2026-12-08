import { directionsOf, fullDirections, nameKeyOf, type Direction, type TransportMode } from "./transport-rules";

/**
 * Phase 7A-M5 (O10) — pure next-session rollover planning. The same function plans the preview and, under the route
 * locks, each confirm batch, so the preview shows exactly what confirm would do with the same data.
 *
 * A LIVE allocation of the source session is copied when ALL hold, else it is skipped with one reason:
 *   1. the student was PROMOTED (a CONFIRMED promotion decision with a next-session enrollment) — detained, leaving or
 *      undecided students are not copied (O10 "promoted only"; the office allocates them by hand);
 *   2. that enrollment is in the target session and ACTIVE;
 *   3. the student has no allocation in the target session — LIVE or ENDED (review L-2: a re-run never re-creates
 *      transport the office ended on purpose; re-running a rollover copies nothing twice);
 *   4. the target session has an ACTIVE route with the same code, and an ACTIVE stop on it with the same name
 *      (case and spacing ignored);
 *   5. the route has a seat in every direction of the mode (hard block, O6) — counted from the target's current
 *      seats plus the copies planned before it, in name order.
 * The start date is the requested date, but never before the student's next-session enrollment began.
 */
export type RolloverSkip = "NOT_PROMOTED" | "NOT_ENROLLED" | "ALREADY_ALLOCATED" | "NO_ROUTE" | "NO_STOP" | "ROUTE_FULL";

export const SKIP_LABEL: Record<RolloverSkip, string> = {
  NOT_PROMOTED: "Not promoted (detained, leaving or no confirmed decision)",
  NOT_ENROLLED: "Not enrolled in the next session",
  ALREADY_ALLOCATED: "Already has (or had) transport in the next session",
  NO_ROUTE: "No active route with this code in the next session",
  NO_STOP: "No active stop with this name on that route",
  ROUTE_FULL: "The route is full",
};

export interface RolloverSource {
  allocationId: string;
  studentId: string;
  fullName: string;
  routeCode: string;
  stopName: string;
  mode: TransportMode;
}

export interface RolloverStudentFacts {
  /** CONFIRMED PROMOTE decision in the source session. */
  promoted: boolean;
  /** The decision's next-session enrollment, when it is in the target session. */
  targetEnrollment: { status: string; enrolledOn: string } | null;
  /** Any allocation (LIVE or ENDED) in the target session. */
  hasTransportInTarget: boolean;
}

export interface RolloverTargetRoute {
  id: string;
  code: string;
  isActive: boolean;
  /** Seat limit per direction (vehicle seats or the lower cap; 0 = no vehicle). */
  limit: number;
  /** Seats taken now in the target session (LIVE allocations, ACTIVE enrollments). */
  taken: Record<Direction, number>;
  stops: readonly { id: string; name: string; isActive: boolean }[];
}

export type RolloverItem =
  | { source: RolloverSource; outcome: "COPY"; routeId: string; stopId: string; startOn: string }
  | { source: RolloverSource; outcome: "SKIP"; reason: RolloverSkip };

/** Deterministic order: name, then student id (preview and confirm batches agree). */
export function rolloverOrder(a: RolloverSource, b: RolloverSource): number {
  return a.fullName.localeCompare(b.fullName, "en") || (a.studentId < b.studentId ? -1 : a.studentId > b.studentId ? 1 : 0);
}

export function planRollover(sources: readonly RolloverSource[], facts: ReadonlyMap<string, RolloverStudentFacts>, routes: readonly RolloverTargetRoute[], startOn: string): RolloverItem[] {
  const byCode = new Map(routes.map((r) => [r.code, { ...r, taken: { ...r.taken } }]));
  const out: RolloverItem[] = [];
  for (const source of [...sources].sort(rolloverOrder)) {
    const f = facts.get(source.studentId);
    const skip = (reason: RolloverSkip) => out.push({ source, outcome: "SKIP", reason });
    if (!f || !f.promoted) {
      skip("NOT_PROMOTED");
      continue;
    }
    if (!f.targetEnrollment || f.targetEnrollment.status !== "ACTIVE") {
      skip("NOT_ENROLLED");
      continue;
    }
    if (f.hasTransportInTarget) {
      skip("ALREADY_ALLOCATED");
      continue;
    }
    const route = byCode.get(source.routeCode);
    if (!route || !route.isActive) {
      skip("NO_ROUTE");
      continue;
    }
    const key = nameKeyOf(source.stopName);
    const stop = route.stops.find((s) => s.isActive && nameKeyOf(s.name) === key);
    if (!stop) {
      skip("NO_STOP");
      continue;
    }
    if (route.limit === 0 || fullDirections(route.limit, route.taken, source.mode).length > 0) {
      skip("ROUTE_FULL");
      continue;
    }
    for (const d of directionsOf(source.mode)) route.taken[d] += 1;
    out.push({ source, outcome: "COPY", routeId: route.id, stopId: stop.id, startOn: startOn < f.targetEnrollment.enrolledOn ? f.targetEnrollment.enrolledOn : startOn });
  }
  return out;
}

/** Counts per outcome for the preview header and the audit row (no names). */
export function rolloverCounts(items: readonly RolloverItem[]): { copy: number; skip: Record<RolloverSkip, number> } {
  const skip: Record<RolloverSkip, number> = { NOT_PROMOTED: 0, NOT_ENROLLED: 0, ALREADY_ALLOCATED: 0, NO_ROUTE: 0, NO_STOP: 0, ROUTE_FULL: 0 };
  let copy = 0;
  for (const i of items) {
    if (i.outcome === "COPY") copy += 1;
    else skip[i.reason] += 1;
  }
  return { copy, skip };
}
