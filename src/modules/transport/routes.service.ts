import { prisma, type Tx } from "@/lib/db";
import { audit, type AuditActor } from "@/lib/audit";
import { isTransactionBusy, isUniqueViolationOf } from "@/lib/db-errors";
import { ConflictError, NotFoundError, ServiceBusyError, ValidationError } from "@/lib/errors";
import { moneyString } from "@/lib/money";
import type { AuthContext } from "@/lib/rbac/authorize";
import { lockSessionShared, sessionOptions } from "@/modules/academic/academic.tx";
import { lockEligibleCrewEmployee } from "@/modules/hr/hr.tx";
import { resyncStudentChargesTx } from "./allocation-sync.tx";
import { seatCapProblem, seatLimit } from "./transport-rules";
import { assertTransportAssign, assertTransportManage, assertTransportRead } from "./transport.policy";
import type { CreateRouteInput, CreateStopInput, ReorderStopsInput, RouteActiveInput, StopActiveInput, UpdateRouteInput, UpdateStopInput } from "./transport.schemas";
import { lockRoutesTx, lockVehicleTx, maxSeatsTakenTx, seatsTakenTx, setLockTimeout } from "./transport.tx";

/**
 * Phase 7A-M4 — routes and stops (O3, O6, O8). `transport.read` (ALL) views; `transport.manage` (ALL) writes.
 *
 * - A route belongs to one session (unique code). Its vehicle must not be retired; its seat limit per direction is the
 *   vehicle's seats or a lower cap (O6, never higher). Changing the vehicle or the cap below the seats already
 *   allocated is refused (no override).
 * - Crew (KI-114, review 7A-M2 L-1): assigning a driver / attendant re-checks under lock that the crew row is active
 *   with the right role AND — for a staff member — that the employee is still ACTIVE and NON_TEACHING
 *   (`lockEligibleCrewEmployee`, FOR SHARE, so an HR status change waits).
 * - Stops: ordered (unique sequence per route), each pointing to an active fare slab of the same session (composite
 *   FK). A stop's slab change re-prices un-invoiced transport charges of the students at that stop (O5).
 *
 * Lock order: academic_session FOR SHARE → vehicle row → route row(s) ORDER BY id → crew / employee FOR SHARE → stop
 * rows → fees `lockFeeSetup` (allocations: student → session → routes → allocation → fees).
 */
const actorOf = (ctx: AuthContext): AuditActor => ({ userId: ctx.userId, label: ctx.username, ipHash: ctx.ipHash, requestId: ctx.requestId });
const CODE_KEY = { index: "transport_route_academic_session_id_code_key", fields: ["academic_session_id", "code"] };
/** Reorder moves stops above this offset first (the sequence CHECK is ≥ 1, so the two-phase update can't go negative). */
const REORDER_OFFSET = 1000;
const MAX_STOPS = 100;

const fail = (e: unknown): never => {
  if (isTransactionBusy(e)) throw new ServiceBusyError();
  if (isUniqueViolationOf(e, CODE_KEY)) throw new ValidationError("Another route in this session has this code.", [{ path: "code", message: "Already used." }]);
  throw e;
};

async function writableSession(tx: Tx, academicSessionId: string) {
  if ((await lockSessionShared(tx, academicSessionId)) === "CLOSED") throw new ConflictError("This academic session is closed.");
}

// ───────────────────────────── reads ─────────────────────────────

export async function listRoutes(ctx: AuthContext, academicSessionId: string) {
  assertTransportRead(ctx);
  const rows = await prisma.transportRoute.findMany({
    where: { academicSessionId },
    orderBy: [{ isActive: "desc" }, { code: "asc" }],
    take: 200,
    select: {
      id: true,
      code: true,
      name: true,
      seatCap: true,
      isActive: true,
      vehicle: { select: { id: true, label: true, registrationNo: true, seatingCapacity: true } },
      _count: { select: { stops: { where: { isActive: true } } } },
    },
  });
  const taken = await seatsTakenTx(
    prisma,
    rows.map((r) => r.id),
  );
  return rows.map((r) => ({
    id: r.id,
    code: r.code,
    name: r.name,
    isActive: r.isActive,
    vehicle: r.vehicle && { id: r.vehicle.id, label: r.vehicle.label, registrationNo: r.vehicle.registrationNo },
    seats: seatLimit(r.vehicle?.seatingCapacity ?? null, r.seatCap),
    taken: taken.get(r.id) ?? { PICKUP: 0, DROP: 0 },
    stops: r._count.stops,
  }));
}

const crewName = (c: { externalName: string | null; employee: { fullName: string } | null } | null) => (c ? (c.employee?.fullName ?? c.externalName ?? "—") : null);

export async function getRoute(ctx: AuthContext, id: string) {
  assertTransportRead(ctx);
  const r = await prisma.transportRoute.findUnique({
    where: { id },
    select: {
      id: true,
      academicSessionId: true,
      code: true,
      name: true,
      seatCap: true,
      isActive: true,
      version: true,
      academicSession: { select: { name: true, status: true } },
      vehicleId: true,
      driverCrewId: true,
      attendantCrewId: true,
      vehicle: { select: { id: true, label: true, registrationNo: true, seatingCapacity: true, status: true } },
      driver: { select: { externalName: true, employee: { select: { fullName: true } } } },
      attendant: { select: { externalName: true, employee: { select: { fullName: true } } } },
      stops: {
        orderBy: { sequence: "asc" },
        take: MAX_STOPS,
        select: { id: true, name: true, sequence: true, pickupTime: true, dropTime: true, isActive: true, version: true, fareSlabId: true, fareSlab: { select: { name: true, amount: true, oneWayAmount: true } } },
      },
    },
  });
  if (!r) throw new NotFoundError("Route not found.");
  const taken = (await seatsTakenTx(prisma, [r.id])).get(r.id) ?? { PICKUP: 0, DROP: 0 };
  const hhmm = (d: Date | null) => (d ? d.toISOString().slice(11, 16) : null);
  return {
    ...r,
    driverName: crewName(r.driver),
    attendantName: crewName(r.attendant),
    seats: seatLimit(r.vehicle?.seatingCapacity ?? null, r.seatCap),
    taken,
    stops: r.stops.map((s) => ({
      ...s,
      pickupTime: hhmm(s.pickupTime),
      dropTime: hhmm(s.dropTime),
      fareSlabName: s.fareSlab.name,
      amount: moneyString(s.fareSlab.amount.toString()),
      oneWayAmount: s.fareSlab.oneWayAmount && moneyString(s.fareSlab.oneWayAmount.toString()),
    })),
  };
}

/** Options for the route form: active vehicles and active crew (driver slot = DRIVER; attendant slot = CONDUCTOR / ATTENDANT). */
export async function routeFormOptions(ctx: AuthContext) {
  assertTransportManage(ctx);
  const [vehicles, crew] = await Promise.all([
    prisma.transportVehicle.findMany({ where: { deletedAt: null, status: { not: "RETIRED" } }, orderBy: { label: "asc" }, take: 500, select: { id: true, label: true, registrationNo: true, seatingCapacity: true } }),
    prisma.transportCrew.findMany({ where: { isActive: true }, orderBy: { createdAt: "asc" }, take: 500, select: { id: true, role: true, externalName: true, employee: { select: { fullName: true } } } }),
  ]);
  const named = crew.map((c) => ({ id: c.id, role: c.role, name: crewName(c) ?? "—" }));
  return { vehicles, drivers: named.filter((c) => c.role === "DRIVER"), attendants: named.filter((c) => c.role !== "DRIVER") };
}

// ───────────────────────────── crew and vehicle checks ─────────────────────────────

type Slot = "driverCrewId" | "attendantCrewId";

/** KI-114: the crew row FOR SHARE (active, right role) and, for staff crew, the employee's eligibility under lock. */
async function assertCrewAssignableTx(tx: Tx, crewId: string, slot: Slot): Promise<void> {
  const refuse = (message: string) => new ValidationError(message, [{ path: slot, message }]);
  const [c] = await tx.$queryRaw<{ role: string; is_active: boolean; employee_id: string | null }[]>`
    SELECT role::text AS role, is_active, employee_id FROM transport_crew WHERE id = ${crewId} FOR SHARE`;
  if (!c || !c.is_active) throw refuse("Choose an active crew member.");
  if (slot === "driverCrewId" ? c.role !== "DRIVER" : c.role === "DRIVER") throw refuse(slot === "driverCrewId" ? "Choose a driver." : "Choose a conductor or attendant.");
  if (c.employee_id) {
    try {
      await lockEligibleCrewEmployee(tx, c.employee_id);
    } catch (e) {
      if (e instanceof ValidationError) throw refuse("This staff member is no longer active non-teaching staff. Update the crew list first.");
      throw e;
    }
  }
}

async function vehicleSeatsTx(tx: Tx, vehicleId: string | null): Promise<number | null> {
  if (!vehicleId) return null;
  const v = await lockVehicleTx(tx, vehicleId);
  if (v.status === "RETIRED") throw new ValidationError("This vehicle is retired.", [{ path: "vehicleId", message: "Retired." }]);
  return v.seatingCapacity;
}

// ───────────────────────────── route writes ─────────────────────────────

export async function createRoute(ctx: AuthContext, input: CreateRouteInput) {
  assertTransportManage(ctx);
  try {
    return await prisma.$transaction(async (tx) => {
      await setLockTimeout(tx);
      await writableSession(tx, input.academicSessionId);
      const seats = await vehicleSeatsTx(tx, input.vehicleId);
      const capProblem = seatCapProblem(input.seatCap, seats);
      if (capProblem) throw new ValidationError(capProblem, [{ path: "seatCap", message: capProblem }]);
      if (input.driverCrewId) await assertCrewAssignableTx(tx, input.driverCrewId, "driverCrewId");
      if (input.attendantCrewId) await assertCrewAssignableTx(tx, input.attendantCrewId, "attendantCrewId");
      const row = await tx.transportRoute.create({
        data: { academicSessionId: input.academicSessionId, code: input.code, name: input.name, vehicleId: input.vehicleId, driverCrewId: input.driverCrewId, attendantCrewId: input.attendantCrewId, seatCap: input.seatCap },
        select: { id: true },
      });
      await audit(tx, actorOf(ctx), { action: "transport.route.create", entityType: "TransportRoute", entityId: row.id, after: input });
      return row;
    });
  } catch (e) {
    return fail(e);
  }
}

export async function updateRoute(ctx: AuthContext, input: UpdateRouteInput) {
  assertTransportManage(ctx);
  try {
    await prisma.$transaction(async (tx) => {
      await setLockTimeout(tx);
      // Session (shared) → vehicle → route, the same order as allocations (session → routes) and vehicle edits
      // (vehicle → routes). A route's session never changes, so reading it before the lock is safe.
      const peek = await tx.transportRoute.findUnique({ where: { id: input.id }, select: { academicSessionId: true } });
      if (!peek) throw new NotFoundError("Route not found.");
      await writableSession(tx, peek.academicSessionId);
      const seats = await vehicleSeatsTx(tx, input.vehicleId);
      const [route] = await lockRoutesTx(tx, [input.id]);
      if (!route) throw new NotFoundError("Route not found.");
      if (route.version !== input.version) throw new ConflictError("Someone else changed this route. Reload and try again.");
      const before = await tx.transportRoute.findUniqueOrThrow({ where: { id: input.id }, select: { code: true, name: true, vehicleId: true, driverCrewId: true, attendantCrewId: true, seatCap: true } });
      const capProblem = seatCapProblem(input.seatCap, seats);
      if (capProblem) throw new ValidationError(capProblem, [{ path: "seatCap", message: capProblem }]);
      if (before.vehicleId !== input.vehicleId || before.seatCap !== input.seatCap) {
        const taken = await maxSeatsTakenTx(tx, [input.id]);
        const limit = seatLimit(seats, input.seatCap);
        if (taken > limit) throw new ConflictError(`${taken} students are allocated on this route — more than ${limit} seats. Move students first.`);
      }
      // KI-114: re-checked whenever a crew slot is (re)assigned.
      if (input.driverCrewId && input.driverCrewId !== before.driverCrewId) await assertCrewAssignableTx(tx, input.driverCrewId, "driverCrewId");
      if (input.attendantCrewId && input.attendantCrewId !== before.attendantCrewId) await assertCrewAssignableTx(tx, input.attendantCrewId, "attendantCrewId");
      const { id, version, ...data } = input;
      void version;
      await tx.transportRoute.update({ where: { id }, data: { ...data, version: { increment: 1 } } });
      await audit(tx, actorOf(ctx), { action: "transport.route.update", entityType: "TransportRoute", entityId: id, before, after: data });
    });
  } catch (e) {
    fail(e);
  }
}

/** Deactivate only with no live allocation on the route. */
export async function setRouteActive(ctx: AuthContext, input: RouteActiveInput) {
  assertTransportManage(ctx);
  try {
    await prisma.$transaction(async (tx) => {
      const [route] = await lockRoutesTx(tx, [input.id]);
      if (!route) throw new NotFoundError("Route not found.");
      if (route.version !== input.version) throw new ConflictError("Someone else changed this route. Reload and try again.");
      if (route.isActive === input.isActive) return;
      if (!input.isActive && (await tx.studentTransport.count({ where: { routeId: route.id, status: "LIVE" } })) > 0) throw new ConflictError("Students are still allocated on this route. End or move them first.");
      await tx.transportRoute.update({ where: { id: route.id }, data: { isActive: input.isActive, version: { increment: 1 } } });
      await audit(tx, actorOf(ctx), { action: "transport.route.active", entityType: "TransportRoute", entityId: route.id, before: { isActive: route.isActive }, after: { isActive: input.isActive } });
    });
  } catch (e) {
    fail(e);
  }
}

// ───────────────────────────── stops ─────────────────────────────

const asTime = (t: string | null) => (t === null ? null : new Date(`1970-01-01T${t}:00.000Z`));

async function activeSlabOfSession(tx: Tx, fareSlabId: string, academicSessionId: string) {
  const s = await tx.transportFareSlab.findFirst({ where: { id: fareSlabId, academicSessionId, isActive: true }, select: { id: true } });
  if (!s) throw new ValidationError("Choose an active fare slab of this session.", [{ path: "fareSlabId", message: "Unknown or inactive slab." }]);
}

/** Every route write that changes its stops bumps the route version (it guards the reorder list). */
async function lockRouteForStops(tx: Tx, routeId: string) {
  const peek = await tx.transportRoute.findUnique({ where: { id: routeId }, select: { academicSessionId: true } });
  if (!peek) throw new NotFoundError("Route not found.");
  await writableSession(tx, peek.academicSessionId); // session before route (lock order)
  const [route] = await lockRoutesTx(tx, [routeId]);
  if (!route) throw new NotFoundError("Route not found.");
  return route;
}

export async function createStop(ctx: AuthContext, input: CreateStopInput) {
  assertTransportManage(ctx);
  try {
    return await prisma.$transaction(async (tx) => {
      const route = await lockRouteForStops(tx, input.routeId);
      if (!route.isActive) throw new ConflictError("This route is inactive.");
      await activeSlabOfSession(tx, input.fareSlabId, route.academicSessionId);
      const agg = await tx.transportStop.aggregate({ where: { routeId: route.id }, _max: { sequence: true }, _count: true });
      if (agg._count >= MAX_STOPS) throw new ConflictError(`A route has at most ${MAX_STOPS} stops.`);
      const stop = await tx.transportStop.create({
        data: { routeId: route.id, academicSessionId: route.academicSessionId, name: input.name, sequence: (agg._max.sequence ?? 0) + 1, pickupTime: asTime(input.pickupTime), dropTime: asTime(input.dropTime), fareSlabId: input.fareSlabId },
        select: { id: true },
      });
      await tx.transportRoute.update({ where: { id: route.id }, data: { version: { increment: 1 } } });
      await audit(tx, actorOf(ctx), { action: "transport.stop.create", entityType: "TransportStop", entityId: stop.id, after: { routeId: route.id, name: input.name, fareSlabId: input.fareSlabId } });
      return stop;
    });
  } catch (e) {
    return fail(e);
  }
}

async function lockStop(tx: Tx, id: string, version: number) {
  const peek = await tx.transportStop.findUnique({ where: { id }, select: { routeId: true } });
  if (!peek) throw new NotFoundError("Stop not found.");
  const route = await lockRouteForStops(tx, peek.routeId);
  await tx.$queryRaw`SELECT id FROM transport_stop WHERE id = ${id} FOR UPDATE`;
  const s = await tx.transportStop.findUniqueOrThrow({ where: { id }, select: { id: true, routeId: true, name: true, fareSlabId: true, pickupTime: true, dropTime: true, isActive: true, version: true } });
  if (s.version !== version || s.routeId !== route.id) throw new ConflictError("Someone else changed this stop. Reload and try again.");
  return { stop: s, route };
}

export async function updateStop(ctx: AuthContext, input: UpdateStopInput) {
  assertTransportManage(ctx);
  try {
    return await prisma.$transaction(
      async (tx) => {
        const { stop, route } = await lockStop(tx, input.id, input.version);
        if (stop.fareSlabId !== input.fareSlabId) await activeSlabOfSession(tx, input.fareSlabId, route.academicSessionId);
        await tx.transportStop.update({ where: { id: stop.id }, data: { name: input.name, pickupTime: asTime(input.pickupTime), dropTime: asTime(input.dropTime), fareSlabId: input.fareSlabId, version: { increment: 1 } } });
        // O5: a different slab re-prices the un-invoiced charges of everyone who uses (or used) this stop.
        let resynced = 0;
        if (stop.fareSlabId !== input.fareSlabId) {
          const students = await tx.studentTransport.findMany({ where: { stopId: stop.id }, distinct: ["studentId"], orderBy: { studentId: "asc" }, take: 2001, select: { studentId: true } });
          if (students.length > 2000) throw new ConflictError("Too many students use this stop to change its fare in one step.");
          for (const s of students) await resyncStudentChargesTx(tx, actorOf(ctx), s.studentId, route.academicSessionId);
          resynced = students.length;
        }
        await audit(tx, actorOf(ctx), { action: "transport.stop.update", entityType: "TransportStop", entityId: stop.id, before: { name: stop.name, fareSlabId: stop.fareSlabId }, after: { name: input.name, fareSlabId: input.fareSlabId, studentsResynced: resynced } });
        return { studentsResynced: resynced };
      },
      { timeout: 60_000 },
    );
  } catch (e) {
    return fail(e);
  }
}

export async function setStopActive(ctx: AuthContext, input: StopActiveInput) {
  assertTransportManage(ctx);
  try {
    await prisma.$transaction(async (tx) => {
      const { stop, route } = await lockStop(tx, input.id, input.version);
      if (stop.isActive === input.isActive) return;
      if (!input.isActive && (await tx.studentTransport.count({ where: { stopId: stop.id, status: "LIVE" } })) > 0) throw new ConflictError("Students are still allocated at this stop. Move them first.");
      if (input.isActive) await activeSlabOfSession(tx, stop.fareSlabId, route.academicSessionId);
      await tx.transportStop.update({ where: { id: stop.id }, data: { isActive: input.isActive, version: { increment: 1 } } });
      await audit(tx, actorOf(ctx), { action: "transport.stop.active", entityType: "TransportStop", entityId: stop.id, before: { isActive: stop.isActive }, after: { isActive: input.isActive } });
    });
  } catch (e) {
    fail(e);
  }
}

/** New order for ALL stops of the route (route version guards the list). Two phases: offset, then 1..n. */
export async function reorderStops(ctx: AuthContext, input: ReorderStopsInput) {
  assertTransportManage(ctx);
  try {
    await prisma.$transaction(async (tx) => {
      const route = await lockRouteForStops(tx, input.routeId);
      if (route.version !== input.version) throw new ConflictError("Someone else changed this route. Reload and try again.");
      const stops = await tx.transportStop.findMany({ where: { routeId: route.id }, select: { id: true } });
      const given = new Set(input.stopIds);
      if (stops.length !== input.stopIds.length || stops.some((s) => !given.has(s.id))) throw new ValidationError("List every stop of the route exactly once.", [{ path: "stopIds", message: "Stops don't match the route." }]);
      await tx.$executeRaw`UPDATE transport_stop SET sequence = sequence + ${REORDER_OFFSET}, updated_at = now() WHERE route_id = ${route.id}`;
      for (const [i, id] of input.stopIds.entries()) await tx.transportStop.update({ where: { id }, data: { sequence: i + 1, version: { increment: 1 } } });
      await tx.transportRoute.update({ where: { id: route.id }, data: { version: { increment: 1 } } });
      await audit(tx, actorOf(ctx), { action: "transport.stop.reorder", entityType: "TransportRoute", entityId: route.id, after: { stopIds: input.stopIds } });
    });
  } catch (e) {
    fail(e);
  }
}

/** Sessions for the transport pages' picker (names and status only; `academic.read` not required). */
export async function transportSessions(ctx: AuthContext) {
  assertTransportRead(ctx);
  return sessionOptions(prisma);
}

/** Active routes of a session with their active stops and seats left per direction — for the allocation forms. */
export async function routeChoices(ctx: AuthContext, academicSessionId: string) {
  assertTransportAssign(ctx);
  const rows = await prisma.transportRoute.findMany({
    where: { academicSessionId, isActive: true },
    orderBy: { code: "asc" },
    take: 200,
    select: { id: true, code: true, name: true, seatCap: true, vehicle: { select: { seatingCapacity: true } }, stops: { where: { isActive: true }, orderBy: { sequence: "asc" }, take: MAX_STOPS, select: { id: true, name: true } } },
  });
  const taken = await seatsTakenTx(
    prisma,
    rows.map((r) => r.id),
  );
  return rows.map((r) => {
    const limit = seatLimit(r.vehicle?.seatingCapacity ?? null, r.seatCap);
    const t = taken.get(r.id) ?? { PICKUP: 0, DROP: 0 };
    return { id: r.id, label: `${r.code} — ${r.name}`, seatsLeft: { PICKUP: Math.max(0, limit - t.PICKUP), DROP: Math.max(0, limit - t.DROP) }, stops: r.stops };
  });
}
