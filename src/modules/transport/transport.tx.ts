import { Prisma } from "@/generated/prisma/client";
import type { prisma, Tx } from "@/lib/db";
import { NotFoundError } from "@/lib/errors";
import { seatsTaken, type Direction, type TransportMode } from "./transport-rules";

/**
 * Phase 7A transport locks and seat counts (PHASE_7_PLAN.md §2.4, §2.7). NO AUTHORIZATION HERE: callers authorize.
 * Every lock helper sets a 5 s lock_timeout first (busy → ServiceBusyError in the caller, KI-044).
 *
 * Lock order (never reversed): vehicle row → route rows ORDER BY id → allocation row → fees `lockFeeSetup`.
 */
export async function setLockTimeout(tx: Tx): Promise<void> {
  await tx.$queryRaw`SELECT set_config('lock_timeout', '5s', true) AS lock_timeout`;
}

export async function lockVehicleTx(tx: Tx, vehicleId: string): Promise<{ id: string; version: number; seatingCapacity: number; status: string }> {
  await setLockTimeout(tx);
  const rows = await tx.$queryRaw<{ id: string; version: number; seating_capacity: number; status: string }[]>`
    SELECT id, version, seating_capacity, status::text AS status FROM transport_vehicle WHERE id = ${vehicleId} AND deleted_at IS NULL FOR UPDATE`;
  if (rows.length === 0) throw new NotFoundError("Vehicle not found.");
  return { id: rows[0].id, version: rows[0].version, seatingCapacity: rows[0].seating_capacity, status: rows[0].status };
}

/** Locks the given routes in id order (deadlock-free when two writers lock overlapping sets). Missing ids are absent. */
export async function lockRoutesTx(tx: Tx, routeIds: readonly string[]): Promise<{ id: string; academicSessionId: string; vehicleId: string | null; seatCap: number | null; isActive: boolean; version: number }[]> {
  if (routeIds.length === 0) return [];
  await setLockTimeout(tx);
  const ids = [...new Set(routeIds)].sort();
  const rows = await tx.$queryRaw<{ id: string; academic_session_id: string; vehicle_id: string | null; seat_cap: number | null; is_active: boolean; version: number }[]>`
    SELECT id, academic_session_id, vehicle_id, seat_cap, is_active, version FROM transport_route WHERE id IN (${Prisma.join(ids)}) ORDER BY id FOR UPDATE`;
  return rows.map((r) => ({ id: r.id, academicSessionId: r.academic_session_id, vehicleId: r.vehicle_id, seatCap: r.seat_cap, isActive: r.is_active, version: r.version }));
}

/**
 * Seats taken per route and direction: LIVE allocations whose enrollment is ACTIVE (leavers don't hold seats, §2.4).
 * Call with the routes locked so the count can't change underneath.
 */
export async function seatsTakenTx(tx: Tx | typeof prisma, routeIds: readonly string[]): Promise<Map<string, Record<Direction, number>>> {
  const out = new Map<string, Record<Direction, number>>(routeIds.map((id) => [id, { PICKUP: 0, DROP: 0 }]));
  if (routeIds.length === 0) return out;
  const rows = await tx.$queryRaw<{ route_id: string; mode: TransportMode; n: number }[]>`
    SELECT st.route_id, st.mode::text AS mode, count(*)::int AS n
      FROM student_transport st
      JOIN student_enrollment se ON se.student_id = st.student_id AND se.academic_session_id = st.academic_session_id
     WHERE st.route_id IN (${Prisma.join([...new Set(routeIds)])}) AND st.status = 'LIVE' AND se.status = 'ACTIVE'
     GROUP BY st.route_id, st.mode`;
  for (const r of rows) {
    const t = seatsTaken(Array.from({ length: r.n }, () => ({ mode: r.mode })));
    const cur = out.get(r.route_id)!;
    cur.PICKUP += t.PICKUP;
    cur.DROP += t.DROP;
  }
  return out;
}

/** The highest number of seats taken in either direction on any of these routes (for a vehicle-swap check). */
export async function maxSeatsTakenTx(tx: Tx, routeIds: readonly string[]): Promise<number> {
  const m = await seatsTakenTx(tx, routeIds);
  return Math.max(0, ...[...m.values()].map((t) => Math.max(t.PICKUP, t.DROP)));
}

/** Phase 7C TC clearance (O22): does the student hold a LIVE transport allocation (any session)? Read-only, no authorization. */
export async function liveAllocationOfTx(db: Tx | typeof prisma, studentId: string): Promise<boolean> {
  return (await db.studentTransport.count({ where: { studentId, status: "LIVE" }, take: 1 })) > 0;
}
