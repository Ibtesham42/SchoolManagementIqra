import { prisma, type Tx } from "@/lib/db";
import { audit, type AuditActor } from "@/lib/audit";
import { isTransactionBusy, isUniqueViolationOf } from "@/lib/db-errors";
import { ConflictError, NotFoundError, ServiceBusyError, ValidationError } from "@/lib/errors";
import type { AuthContext } from "@/lib/rbac/authorize";
import { lockSessionShared, sessionFacts } from "@/modules/academic/academic.tx";
import { enrollmentSummary, lockStudentShared, searchEnrollments, sessionEnrollmentsOf } from "@/modules/students/enrollment-reads.tx";
import { canReadGuardianContacts, primaryGuardianContacts } from "@/modules/students/guardian-contacts.tx";
import { resyncStudentChargesTx } from "./allocation-sync.tx";
import { directionsOf, fullDirections, seatLimit, type Direction, type TransportMode } from "./transport-rules";
import { assertTransportAssign, assertTransportRead, canAssignTransport, canManageTransport } from "./transport.policy";
import type { ChangeAllocationInput, CreateAllocationInput, EndAllocationInput, EndLeaversInput } from "./transport.schemas";
import { lockRoutesTx, seatsTakenTx, setLockTimeout } from "./transport.tx";

/**
 * Phase 7A-M4 — student transport allocations (O4, O6, O9; ADR-049). `transport.assign` (ALL) creates, changes and
 * ends; `transport.read` (ALL) views. Students only; one LIVE allocation per student per session (DB partial unique).
 *
 * - Seats (O6): per route per direction (BOTH takes one in each), the vehicle's seats or the route's lower cap, counted
 *   over LIVE allocations with an ACTIVE enrollment under the route row lock — a hard block, no override. A route
 *   without a vehicle has no seats.
 * - Change (O4) = the current allocation ends the day before `changeOn` (on its start day when changed the same day)
 *   and a new one starts on `changeOn`; history is kept. Both routes are locked in id order (no deadlock).
 * - Fees: after every write the student's un-invoiced TRANSPORT charges are re-synced by the fees-owned
 *   `syncTransportChargesTx` in the same transaction (a rolled-back allocation writes no charge). Issued invoices and
 *   receipts are never touched.
 *
 * Lock order (plan §2.7): student FOR SHARE → academic_session FOR SHARE → route rows FOR UPDATE ORDER BY id →
 * allocation row FOR UPDATE → fees `lockFeeSetup`.
 */
const actorOf = (ctx: AuthContext): AuditActor => ({ userId: ctx.userId, label: ctx.username, ipHash: ctx.ipHash, requestId: ctx.requestId });
const LIVE_KEY = { index: "student_transport_live_key", fields: ["student_id", "academic_session_id"] };
const DAY = 86_400_000;
const iso = (d: Date) => d.toISOString().slice(0, 10);
const asDate = (d: string) => new Date(`${d}T00:00:00.000Z`);
const dayBefore = (d: string) => iso(new Date(asDate(d).getTime() - DAY));
const DIRECTION_LABEL: Record<Direction, string> = { PICKUP: "pick-up", DROP: "drop" };

const fail = (e: unknown): never => {
  if (isTransactionBusy(e)) throw new ServiceBusyError();
  if (isUniqueViolationOf(e, LIVE_KEY)) throw new ConflictError("This student already has transport in this session. Change or end it instead.");
  throw e;
};

// ───────────────────────────── reads ─────────────────────────────

/** Students of the session for the allocation form, with their live allocation (if any). */
export async function searchStudentsForTransport(ctx: AuthContext, academicSessionId: string, q: string) {
  assertTransportAssign(ctx);
  const found = await searchEnrollments(prisma, academicSessionId, q);
  const live = await prisma.studentTransport.findMany({ where: { academicSessionId, status: "LIVE", studentId: { in: found.map((f) => f.studentId) } }, select: { studentId: true, id: true } });
  const liveOf = new Map(live.map((l) => [l.studentId, l.id]));
  return found.map((f) => ({ ...f, liveAllocationId: liveOf.get(f.studentId) ?? null }));
}

/** One student's allocations, newest first (the student "Transport" tab and the allocation page). */
export async function getStudentTransport(ctx: AuthContext, studentId: string) {
  assertTransportRead(ctx);
  const rows = await prisma.studentTransport.findMany({
    where: { studentId },
    orderBy: [{ startOn: "desc" }, { createdAt: "desc" }],
    take: 50,
    select: {
      id: true,
      academicSessionId: true,
      mode: true,
      startOn: true,
      endOn: true,
      status: true,
      endedReason: true,
      version: true,
      route: { select: { id: true, code: true, name: true, academicSession: { select: { name: true } } } },
      stop: { select: { id: true, name: true, pickupTime: true, dropTime: true } },
    },
  });
  const hhmm = (d: Date | null) => (d ? d.toISOString().slice(11, 16) : null);
  return rows.map((r) => ({
    id: r.id,
    academicSessionId: r.academicSessionId,
    sessionName: r.route.academicSession.name,
    mode: r.mode,
    startOn: iso(r.startOn),
    endOn: r.endOn ? iso(r.endOn) : null,
    status: r.status,
    endedReason: r.endedReason,
    version: r.version,
    route: { id: r.route.id, code: r.route.code, name: r.route.name },
    stop: { id: r.stop.id, name: r.stop.name, pickupTime: hhmm(r.stop.pickupTime), dropTime: hhmm(r.stop.dropTime) },
  }));
}

/**
 * Route manifest (print view, plan §2.6: domain read only, no CSV): stops in order, the students boarding there (LIVE,
 * enrollment ACTIVE), class / section and mode. The primary guardian's phone (plan §11: the only contact on a
 * manifest; no DOB / address) is included only for staff who run transport (`transport.manage` / `.assign`) or who
 * may already read guardian contacts (whole-school `student.read`) — review 7A-M4 decision, R8.
 */
export async function routeManifest(ctx: AuthContext, routeId: string) {
  assertTransportRead(ctx);
  const route = await prisma.transportRoute.findUnique({
    where: { id: routeId },
    select: {
      id: true,
      code: true,
      name: true,
      academicSessionId: true,
      academicSession: { select: { name: true } },
      vehicle: { select: { label: true, registrationNo: true } },
      driver: { select: { externalName: true, employee: { select: { fullName: true } } } },
      attendant: { select: { externalName: true, employee: { select: { fullName: true } } } },
      stops: { where: { isActive: true }, orderBy: { sequence: "asc" }, take: 100, select: { id: true, name: true, sequence: true, pickupTime: true, dropTime: true } },
    },
  });
  if (!route) throw new NotFoundError("Route not found.");
  // Review 7A-M4 L-2: read one past the bound so a cut-off manifest says so (never a silently shorter list).
  const MANIFEST_MAX = 200;
  const fetched = await prisma.studentTransport.findMany({
    where: { routeId, status: "LIVE", enrollment: { status: "ACTIVE" } },
    orderBy: { id: "asc" },
    take: MANIFEST_MAX + 1,
    select: { studentId: true, stopId: true, mode: true },
  });
  const truncated = fetched.length > MANIFEST_MAX;
  const allocations = fetched.slice(0, MANIFEST_MAX);
  const ids = allocations.map((a) => a.studentId);
  const showPhones = canManageTransport(ctx) || canAssignTransport(ctx) || canReadGuardianContacts(ctx);
  const [enrollments, phones] = await Promise.all([sessionEnrollmentsOf(prisma, route.academicSessionId, ids), showPhones ? primaryGuardianContacts(prisma, ids) : Promise.resolve(new Map<string, { name: string; phone: string }>())]);
  const hhmm = (d: Date | null) => (d ? d.toISOString().slice(11, 16) : null);
  const name = (c: { externalName: string | null; employee: { fullName: string } | null } | null) => (c ? (c.employee?.fullName ?? c.externalName) : null);
  const riders = allocations
    .map((a) => {
      const e = enrollments.get(a.studentId);
      return { studentId: a.studentId, stopId: a.stopId, mode: a.mode, fullName: e?.fullName ?? "—", studentCode: e?.studentCode ?? "", className: e?.className ?? "", sectionCode: e?.sectionCode ?? "", guardianPhone: showPhones ? (phones.get(a.studentId)?.phone ?? null) : null };
    })
    .sort((x, y) => x.fullName.localeCompare(y.fullName));
  return {
    route: { id: route.id, code: route.code, name: route.name, sessionName: route.academicSession.name, vehicle: route.vehicle, driverName: name(route.driver), attendantName: name(route.attendant) },
    showPhones,
    stops: route.stops.map((s) => ({ id: s.id, name: s.name, sequence: s.sequence, pickupTime: hhmm(s.pickupTime), dropTime: hhmm(s.dropTime), riders: riders.filter((r) => r.stopId === s.id) })),
    total: riders.length,
    truncated,
  };
}

/**
 * Plan §2.4 (pull-based): LIVE allocations of students who LEFT during the session — end them in one tap (or all at
 * once, `endLeaverAllocations`). 7A-M5: only enrollment status LEFT; PROMOTED / DETAINED enrollments (session end) are
 * not leavers — the next session gets its own allocations (rollover), and none of them holds a seat (ACTIVE only).
 */
export async function listLeaverAllocations(ctx: AuthContext, academicSessionId: string) {
  assertTransportRead(ctx);
  const rows = await prisma.studentTransport.findMany({
    where: { academicSessionId, status: "LIVE", enrollment: { status: "LEFT" } },
    orderBy: { startOn: "asc" },
    take: 200,
    select: { id: true, studentId: true, version: true, startOn: true, route: { select: { code: true } }, enrollment: { select: { status: true, leftOn: true } } },
  });
  const labels = await sessionEnrollmentsOf(
    prisma,
    academicSessionId,
    rows.map((r) => r.studentId),
  );
  return rows.map((r) => ({ id: r.id, version: r.version, studentId: r.studentId, fullName: labels.get(r.studentId)?.fullName ?? "—", studentCode: labels.get(r.studentId)?.studentCode ?? "", routeCode: r.route.code, enrollmentStatus: r.enrollment.status, leftOn: r.enrollment.leftOn ? iso(r.enrollment.leftOn) : null, startOn: iso(r.startOn) }));
}

// ───────────────────────────── writes ─────────────────────────────

/** Session open + date inside the session; the enrollment ACTIVE (O9) and the date not before it began. */
async function checkStudentAndDate(tx: Tx, studentId: string, academicSessionId: string, date: string, path: string) {
  const status = await lockSessionShared(tx, academicSessionId);
  if (status === "CLOSED") throw new ConflictError("This academic session is closed.");
  const s = await sessionFacts(tx, academicSessionId);
  if (date < iso(s.startDate) || date > iso(s.endDate)) throw new ValidationError(`Choose a date inside ${s.name}.`, [{ path, message: "Outside the session." }]);
  const e = await enrollmentSummary(tx, studentId, academicSessionId);
  if (!e || e.status !== "ACTIVE") throw new ConflictError("Only students currently enrolled in the session can be given transport.");
  if (date < e.enrolledOn) throw new ValidationError("Choose a date on or after the student joined.", [{ path, message: "Before the student joined." }]);
}

/** The route (locked by the caller) is active, in the session, and the stop is an active stop on it. */
async function checkRouteAndStop(tx: Tx, route: { id: string; academicSessionId: string; isActive: boolean } | undefined, academicSessionId: string, stopId: string) {
  if (!route || route.academicSessionId !== academicSessionId) throw new ValidationError("Choose a route of this session.", [{ path: "routeId", message: "Unknown route." }]);
  if (!route.isActive) throw new ConflictError("This route is inactive.");
  const stop = await tx.transportStop.findFirst({ where: { id: stopId, routeId: route.id, isActive: true }, select: { id: true } });
  if (!stop) throw new ValidationError("Choose an active stop on this route.", [{ path: "stopId", message: "Unknown stop." }]);
}

/** O6 hard block. `release` = an allocation on this route that the same write gives up (a change within the route). */
async function assertSeats(tx: Tx, route: { id: string; vehicleId: string | null; seatCap: number | null }, mode: TransportMode, release?: { mode: TransportMode; holdsSeat: boolean }) {
  const vehicle = route.vehicleId ? await tx.transportVehicle.findUnique({ where: { id: route.vehicleId }, select: { seatingCapacity: true } }) : null;
  const limit = seatLimit(vehicle?.seatingCapacity ?? null, route.seatCap);
  if (limit === 0) throw new ConflictError("This route has no vehicle yet, so it has no seats.");
  const taken = { ...((await seatsTakenTx(tx, [route.id])).get(route.id) ?? { PICKUP: 0, DROP: 0 }) };
  if (release?.holdsSeat) for (const d of directionsOf(release.mode)) taken[d] -= 1;
  const full = fullDirections(limit, taken, mode);
  if (full.length) throw new ConflictError(`This route is full for ${full.map((d) => DIRECTION_LABEL[d]).join(" and ")} (${limit} seats).`);
}

async function lockAllocation(tx: Tx, id: string, version: number) {
  const rows = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM student_transport WHERE id = ${id} FOR UPDATE`;
  if (rows.length === 0) throw new NotFoundError("Allocation not found.");
  const a = await tx.studentTransport.findUniqueOrThrow({ where: { id }, select: { id: true, studentId: true, academicSessionId: true, routeId: true, stopId: true, mode: true, startOn: true, status: true, version: true, enrollment: { select: { status: true } } } });
  if (a.version !== version) throw new ConflictError("Someone else changed this allocation. Reload and try again.");
  if (a.status !== "LIVE") throw new ConflictError("This allocation has already ended.");
  return a;
}

export async function createAllocation(ctx: AuthContext, input: CreateAllocationInput) {
  assertTransportAssign(ctx);
  try {
    return await prisma.$transaction(async (tx) => {
      await setLockTimeout(tx);
      if (!(await lockStudentShared(tx, input.studentId))) throw new NotFoundError("Student not found.");
      await checkStudentAndDate(tx, input.studentId, input.academicSessionId, input.startOn, "startOn");
      const [route] = await lockRoutesTx(tx, [input.routeId]);
      await checkRouteAndStop(tx, route, input.academicSessionId, input.stopId);
      await assertSeats(tx, route, input.mode);
      const row = await tx.studentTransport.create({
        data: { studentId: input.studentId, academicSessionId: input.academicSessionId, routeId: input.routeId, stopId: input.stopId, mode: input.mode, startOn: asDate(input.startOn), createdById: ctx.userId },
        select: { id: true },
      });
      const charges = await resyncStudentChargesTx(tx, actorOf(ctx), input.studentId, input.academicSessionId);
      await audit(tx, actorOf(ctx), { action: "transport.allocation.create", entityType: "StudentTransport", entityId: row.id, after: { ...input, charges } });
      return { id: row.id, charges };
    });
  } catch (e) {
    return fail(e);
  }
}

export async function changeAllocation(ctx: AuthContext, input: ChangeAllocationInput) {
  assertTransportAssign(ctx);
  try {
    return await prisma.$transaction(async (tx) => {
      await setLockTimeout(tx);
      const peek = await tx.studentTransport.findUnique({ where: { id: input.id }, select: { studentId: true, academicSessionId: true, routeId: true } });
      if (!peek) throw new NotFoundError("Allocation not found.");
      if (!(await lockStudentShared(tx, peek.studentId))) throw new NotFoundError("Student not found.");
      await checkStudentAndDate(tx, peek.studentId, peek.academicSessionId, input.changeOn, "changeOn");
      // Both routes in id order: two changes crossing between full routes can't deadlock.
      const routes = await lockRoutesTx(tx, [peek.routeId, input.routeId]);
      const old = await lockAllocation(tx, input.id, input.version);
      const oldStart = iso(old.startOn);
      if (input.changeOn < oldStart) throw new ValidationError("Choose a date on or after the current allocation started.", [{ path: "changeOn", message: "Before the current start." }]);
      if (old.routeId === input.routeId && old.stopId === input.stopId && old.mode === input.mode) throw new ValidationError("Nothing to change.", [{ path: "stopId", message: "Same route, stop and mode." }]);
      const target = routes.find((r) => r.id === input.routeId);
      await checkRouteAndStop(tx, target, old.academicSessionId, input.stopId);
      await assertSeats(tx, target!, input.mode, old.routeId === input.routeId ? { mode: old.mode, holdsSeat: old.enrollment.status === "ACTIVE" } : undefined);
      const endOn = input.changeOn === oldStart ? oldStart : dayBefore(input.changeOn);
      await tx.studentTransport.update({ where: { id: old.id }, data: { status: "ENDED", endOn: asDate(endOn), endedAt: new Date(), endedById: ctx.userId, endedReason: "Route, stop or mode changed", version: { increment: 1 } } });
      const row = await tx.studentTransport.create({
        data: { studentId: old.studentId, academicSessionId: old.academicSessionId, routeId: input.routeId, stopId: input.stopId, mode: input.mode, startOn: asDate(input.changeOn), createdById: ctx.userId },
        select: { id: true },
      });
      const charges = await resyncStudentChargesTx(tx, actorOf(ctx), old.studentId, old.academicSessionId);
      await audit(tx, actorOf(ctx), {
        action: "transport.allocation.change",
        entityType: "StudentTransport",
        entityId: row.id,
        before: { id: old.id, routeId: old.routeId, stopId: old.stopId, mode: old.mode },
        after: { routeId: input.routeId, stopId: input.stopId, mode: input.mode, changeOn: input.changeOn, previousEndOn: endOn, charges },
      });
      return { id: row.id, charges };
    });
  } catch (e) {
    return fail(e);
  }
}

export async function endAllocation(ctx: AuthContext, input: EndAllocationInput) {
  assertTransportAssign(ctx);
  return endAllocationTx(ctx, input, false);
}

/**
 * `leaver` (7A-M5 review L-1): the bulk leaver end. Under the student lock it re-checks that the enrollment is still LEFT
 * (a readmission between the list and the click must not end transport) and takes the end date from the leaving date
 * read there, clamped to [start, session end]; `input.endOn` is ignored.
 */
async function endAllocationTx(ctx: AuthContext, input: EndAllocationInput, leaver: boolean) {
  try {
    return await prisma.$transaction(async (tx) => {
      await setLockTimeout(tx);
      const peek = await tx.studentTransport.findUnique({ where: { id: input.id }, select: { studentId: true, academicSessionId: true, routeId: true } });
      if (!peek) throw new NotFoundError("Allocation not found.");
      // Review 7A-M4 I-3: lock only (serializes with a status change); the status is ignored on purpose — leavers must be endable.
      await lockStudentShared(tx, peek.studentId);
      const status = await lockSessionShared(tx, peek.academicSessionId);
      if (status === "CLOSED") throw new ConflictError("This academic session is closed.");
      const s = await sessionFacts(tx, peek.academicSessionId);
      await lockRoutesTx(tx, [peek.routeId]);
      const a = await lockAllocation(tx, input.id, input.version);
      if (leaver) {
        const e = await enrollmentSummary(tx, a.studentId, a.academicSessionId);
        if (!e || e.status !== "LEFT") throw new ConflictError("This student is no longer marked as left.");
        const left = e.leftOn ?? iso(s.endDate);
        input = { ...input, endOn: left < iso(a.startOn) ? iso(a.startOn) : left > iso(s.endDate) ? iso(s.endDate) : left };
      }
      if (input.endOn < iso(a.startOn)) throw new ValidationError("The end date can't be before the start date.", [{ path: "endOn", message: "Before the start." }]);
      if (input.endOn > iso(s.endDate)) throw new ValidationError(`Choose a date inside ${s.name}.`, [{ path: "endOn", message: "After the session." }]);
      await tx.studentTransport.update({ where: { id: a.id }, data: { status: "ENDED", endOn: asDate(input.endOn), endedAt: new Date(), endedById: ctx.userId, endedReason: input.reason, version: { increment: 1 } } });
      const charges = await resyncStudentChargesTx(tx, actorOf(ctx), a.studentId, a.academicSessionId);
      // The reason is free text: kept on the row, not in the audit (the charges L4 precedent).
      await audit(tx, actorOf(ctx), { action: "transport.allocation.end", entityType: "StudentTransport", entityId: a.id, before: { status: "LIVE" }, after: { status: "ENDED", endOn: input.endOn, charges } });
      return { charges };
    });
  } catch (e) {
    return fail(e);
  }
}

/**
 * Phase 7A-M5 — end the listed leavers' allocations, each on the student's leaving date (never before its start, never
 * after the session), with the reason "Left the school". One transaction per allocation through `endAllocation`, so
 * each is locked, audited and fee-synced exactly as a single end, and one failure doesn't undo the others. Only
 * allocations of this session whose enrollment is LEFT are ended; anything else is reported, not ended.
 */
export async function endLeaverAllocations(ctx: AuthContext, input: EndLeaversInput): Promise<{ ended: number; failed: { id: string; message: string }[] }> {
  assertTransportAssign(ctx);
  const rows = await prisma.studentTransport.findMany({ where: { id: { in: input.items.map((i) => i.id) }, academicSessionId: input.academicSessionId }, select: { id: true } });
  const inSession = new Set(rows.map((r) => r.id));
  let ended = 0;
  const failed: { id: string; message: string }[] = [];
  for (const item of input.items) {
    if (!inSession.has(item.id)) {
      failed.push({ id: item.id, message: "Not an allocation of this session." });
      continue;
    }
    try {
      // LEFT and the leaving date are checked inside the locked transaction (review L-1); endOn is replaced there.
      await endAllocationTx(ctx, { id: item.id, version: item.version, endOn: "1970-01-01", reason: "Left the school" }, true);
      ended += 1;
    } catch (e) {
      failed.push({ id: item.id, message: e instanceof Error && "status" in e ? e.message : "Could not end this allocation." });
    }
  }
  return { ended, failed };
}
