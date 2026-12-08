import { prisma, type Tx } from "@/lib/db";
import { audit, type AuditActor } from "@/lib/audit";
import { isTransactionBusy, isUniqueViolationOf } from "@/lib/db-errors";
import { ConflictError, ServiceBusyError, ValidationError } from "@/lib/errors";
import type { AuthContext } from "@/lib/rbac/authorize";
import { lockSessionShared } from "@/modules/academic/academic.tx";
import { lockStudentsShared, promotionOutcomes, sessionEnrollmentsOf } from "@/modules/students/enrollment-reads.tx";
import { resyncStudentChargesTx } from "./allocation-sync.tx";
import { planRollover, rolloverCounts, rolloverOrder, SKIP_LABEL, type RolloverItem, type RolloverSkip, type RolloverSource, type RolloverStudentFacts, type RolloverTargetRoute } from "./rollover.rules";
import { seatLimit, type Direction, type TransportMode } from "./transport-rules";
import { assertTransportManage } from "./transport.policy";
import type { RolloverInput } from "./transport.schemas";
import { lockRoutesTx, seatsTakenTx, setLockTimeout } from "./transport.tx";

/**
 * Phase 7A-M5 (O10, PHASE_7_PLAN §2.7) — next-session transport rollover: preview → confirm. `transport.manage` (ALL).
 *
 * Copies LIVE allocations of the source session onto PROMOTED students' next-session enrollments, on the same-coded
 * routes and same-named stops of the target session (rules and reasons: `rollover.rules.ts`). The source allocations
 * are left as they are (each session has its own; the old session ends with its own dates).
 *
 * Confirm runs in batches of 25 students, one transaction each (R7: the fee-setup lock is held per batch only).
 * In each batch the locks follow the allocation order — students FOR SHARE (id order) → target session FOR SHARE →
 * every target route FOR UPDATE (id order) → fees `lockFeeSetup` (inside the sync) — then the batch is RE-PLANNED with
 * the seats counted under those locks, so a concurrent manual allocation can never overbook a route. Each copy
 * re-syncs the student's next-session transport charges (un-invoiced installments only). Idempotent: a re-run skips
 * students who already have transport in the target session, so a batch that failed busy is simply re-run.
 */
const actorOf = (ctx: AuthContext): AuditActor => ({ userId: ctx.userId, label: ctx.username, ipHash: ctx.ipHash, requestId: ctx.requestId });
const LIVE_KEY = { index: "student_transport_live_key", fields: ["student_id", "academic_session_id"] };
const MAX_SOURCES = 2000;
/**
 * Students per confirm transaction. Each copy re-syncs charges under the school-wide fee-setup lock, which is held
 * until the batch commits — so batches stay small (≈ seconds), and fee collection elsewhere waits at most that long
 * (its own 5 s lock_timeout). Plan §2.7 allows ≤ 200; 25 keeps each hold to a few seconds on the free tier.
 */
const BATCH = 25;
const iso = (d: Date) => d.toISOString().slice(0, 10);
type Db = Tx | typeof prisma;

async function checkSessions(db: Db, input: RolloverInput) {
  if (input.fromSessionId === input.toSessionId) throw new ValidationError("Choose two different sessions.", [{ path: "toSessionId", message: "Same as the source." }]);
  const [from, to] = await Promise.all([
    db.academicSession.findUnique({ where: { id: input.fromSessionId }, select: { id: true, name: true, startDate: true } }),
    db.academicSession.findUnique({ where: { id: input.toSessionId }, select: { id: true, name: true, startDate: true, endDate: true, status: true } }),
  ]);
  if (!from) throw new ValidationError("Choose the session to copy from.", [{ path: "fromSessionId", message: "Unknown session." }]);
  if (!to) throw new ValidationError("Choose the next session.", [{ path: "toSessionId", message: "Unknown session." }]);
  if (to.startDate <= from.startDate) throw new ValidationError("The next session must start after the session you copy from.", [{ path: "toSessionId", message: "Not a later session." }]);
  if (to.status === "CLOSED") throw new ConflictError("The next session is closed.");
  const startOn = input.startOn ?? iso(to.startDate);
  if (startOn < iso(to.startDate) || startOn > iso(to.endDate)) throw new ValidationError(`Choose a start date inside ${to.name}.`, [{ path: "startOn", message: "Outside the session." }]);
  return { from, to, startOn };
}

/** LIVE allocations of the source session (≤ 2,000; more is refused rather than silently cut). */
async function loadSources(db: Db, fromSessionId: string, studentIds?: readonly string[]): Promise<(RolloverSource & { studentCode: string })[]> {
  const rows = await db.studentTransport.findMany({
    where: { academicSessionId: fromSessionId, status: "LIVE", ...(studentIds ? { studentId: { in: [...studentIds] } } : {}) },
    orderBy: { id: "asc" },
    take: MAX_SOURCES + 1,
    select: { id: true, studentId: true, mode: true, route: { select: { code: true } }, stop: { select: { name: true } } },
  });
  if (rows.length > MAX_SOURCES) throw new ConflictError(`More than ${MAX_SOURCES} students have transport in this session; roll over route by route is not supported yet.`);
  const labels = await sessionEnrollmentsOf(
    db,
    fromSessionId,
    rows.map((r) => r.studentId),
  );
  return rows.map((r) => ({ allocationId: r.id, studentId: r.studentId, fullName: labels.get(r.studentId)?.fullName ?? "—", studentCode: labels.get(r.studentId)?.studentCode ?? "", routeCode: r.route.code, stopName: r.stop.name, mode: r.mode as TransportMode }));
}

async function loadFacts(db: Db, fromSessionId: string, toSessionId: string, studentIds: readonly string[]): Promise<Map<string, RolloverStudentFacts>> {
  const [outcomes, live] = await Promise.all([
    promotionOutcomes(db, fromSessionId, studentIds),
    // Review L-2: LIVE or ENDED — a copy the office ended on purpose is never re-created by a re-run.
    db.studentTransport.findMany({ where: { academicSessionId: toSessionId, studentId: { in: [...studentIds] } }, distinct: ["studentId"], select: { studentId: true } }),
  ]);
  const hasAny = new Set(live.map((l) => l.studentId));
  const out = new Map<string, RolloverStudentFacts>();
  for (const id of studentIds) {
    const o = outcomes.get(id);
    const to = o?.to && o.to.academicSessionId === toSessionId ? { status: o.to.status, enrolledOn: o.to.enrolledOn } : null;
    out.set(id, { promoted: o?.decision === "PROMOTE", targetEnrollment: to, hasTransportInTarget: hasAny.has(id) });
  }
  return out;
}

const MAX_ROUTES = 100;

/**
 * Target routes with their seat limit, current seats and stops (≤ 100 stops each). More than 100 routes is refused
 * (fail closed). `onlyIds` (confirm): exactly the routes this batch locked (review L-3), so nothing is planned on a
 * route that isn't locked — a route created mid-run is simply not used by this batch.
 */
async function loadTargetRoutes(db: Db, toSessionId: string, onlyIds?: readonly string[]): Promise<RolloverTargetRoute[]> {
  const routes = await db.transportRoute.findMany({
    where: { academicSessionId: toSessionId, ...(onlyIds ? { id: { in: [...onlyIds] } } : {}) },
    orderBy: { code: "asc" },
    take: MAX_ROUTES + 1,
    select: { id: true, code: true, isActive: true, seatCap: true, vehicle: { select: { seatingCapacity: true } }, stops: { orderBy: { sequence: "asc" }, take: 100, select: { id: true, name: true, isActive: true } } },
  });
  if (routes.length > MAX_ROUTES) throw new ConflictError(`The next session has more than ${MAX_ROUTES} routes; the rollover supports up to ${MAX_ROUTES}.`);
  const taken = await seatsTakenTx(
    db,
    routes.map((r) => r.id),
  );
  return routes.map((r) => ({ id: r.id, code: r.code, isActive: r.isActive, limit: seatLimit(r.vehicle?.seatingCapacity ?? null, r.seatCap), taken: taken.get(r.id) ?? { PICKUP: 0, DROP: 0 }, stops: r.stops }));
}

export interface RolloverPreviewRow {
  studentId: string;
  fullName: string;
  studentCode: string;
  routeCode: string;
  stopName: string;
  mode: TransportMode;
  outcome: "COPY" | "SKIP";
  reason: RolloverSkip | null;
  reasonLabel: string | null;
  startOn: string | null;
}

const rowOf = (i: RolloverItem, codes: ReadonlyMap<string, string>): RolloverPreviewRow => ({
  studentId: i.source.studentId,
  fullName: i.source.fullName,
  studentCode: codes.get(i.source.studentId) ?? "",
  routeCode: i.source.routeCode,
  stopName: i.source.stopName,
  mode: i.source.mode,
  outcome: i.outcome,
  reason: i.outcome === "SKIP" ? i.reason : null,
  reasonLabel: i.outcome === "SKIP" ? SKIP_LABEL[i.reason] : null,
  startOn: i.outcome === "COPY" ? i.startOn : null,
});

/** Preview: exactly the plan confirm would run now (read-only; no locks). */
export async function previewRollover(ctx: AuthContext, input: RolloverInput) {
  assertTransportManage(ctx);
  const { from, to, startOn } = await checkSessions(prisma, input);
  const sources = await loadSources(prisma, from.id);
  const ids = sources.map((s) => s.studentId);
  const [facts, routes] = await Promise.all([loadFacts(prisma, from.id, to.id, ids), loadTargetRoutes(prisma, to.id)]);
  const items = planRollover(sources, facts, routes, startOn);
  const codes = new Map(sources.map((s) => [s.studentId, s.studentCode]));
  const planned = new Map<string, Record<Direction, number>>();
  for (const i of items) {
    if (i.outcome !== "COPY") continue;
    const p = planned.get(i.routeId) ?? { PICKUP: 0, DROP: 0 };
    if (i.source.mode !== "DROP") p.PICKUP += 1;
    if (i.source.mode !== "PICKUP") p.DROP += 1;
    planned.set(i.routeId, p);
  }
  return {
    from: { id: from.id, name: from.name },
    to: { id: to.id, name: to.name },
    startOn,
    counts: rolloverCounts(items),
    rows: items.map((i) => rowOf(i, codes)),
    routes: routes.map((r) => ({ code: r.code, isActive: r.isActive, limit: r.limit, taken: r.taken, planned: planned.get(r.id) ?? { PICKUP: 0, DROP: 0 } })),
  };
}

export interface RolloverResult {
  copied: number;
  skipped: number;
  batches: number;
  skippedRows: RolloverPreviewRow[];
}

/** Confirm: batches of 25, each re-planned under the locks (see the header). Idempotent. */
/** `deps.batchSize` (tests only): smaller batches to exercise seat counting across committed batches. */
export async function confirmRollover(ctx: AuthContext, input: RolloverInput, deps: { batchSize?: number } = {}): Promise<RolloverResult> {
  assertTransportManage(ctx);
  const { from, to, startOn } = await checkSessions(prisma, input);
  const all = await loadSources(prisma, from.id);
  const order = [...all].sort(rolloverOrder).map((s) => s.studentId); // the planner's order, so batches follow the preview
  const codes = new Map(all.map((s) => [s.studentId, s.studentCode]));
  const result: RolloverResult = { copied: 0, skipped: 0, batches: 0, skippedRows: [] };
  const size = Math.min(BATCH, Math.max(1, Math.floor(deps.batchSize ?? BATCH)));
  for (let b = 0; b < order.length; b += size) {
    const batchIds = order.slice(b, b + size);
    try {
      const items = await prisma.$transaction(
        async (tx) => {
          await setLockTimeout(tx);
          const present = await lockStudentsShared(tx, batchIds); // one statement, id order
          if ((await lockSessionShared(tx, to.id)) === "CLOSED") throw new ConflictError("The next session is closed.");
          const routeIds = (await tx.transportRoute.findMany({ where: { academicSessionId: to.id }, orderBy: { id: "asc" }, take: MAX_ROUTES + 1, select: { id: true } })).map((r) => r.id);
          if (routeIds.length > MAX_ROUTES) throw new ConflictError(`The next session has more than ${MAX_ROUTES} routes; the rollover supports up to ${MAX_ROUTES}.`);
          const locked = (await lockRoutesTx(tx, routeIds)).map((r) => r.id);
          const sources = (await loadSources(tx, from.id, batchIds)).filter((s) => present.has(s.studentId));
          const ids = sources.map((s) => s.studentId);
          const [facts, routes] = await Promise.all([loadFacts(tx, from.id, to.id, ids), loadTargetRoutes(tx, to.id, locked)]);
          const planned = planRollover(sources, facts, routes, startOn);
          const created: string[] = [];
          for (const i of planned) {
            if (i.outcome !== "COPY") continue;
            const row = await tx.studentTransport.create({
              data: { studentId: i.source.studentId, academicSessionId: to.id, routeId: i.routeId, stopId: i.stopId, mode: i.source.mode, startOn: new Date(`${i.startOn}T00:00:00.000Z`), createdById: ctx.userId },
              select: { id: true },
            });
            created.push(row.id);
            await resyncStudentChargesTx(tx, actorOf(ctx), i.source.studentId, to.id);
          }
          const c = rolloverCounts(planned);
          // Ids and counts only — no names (the allocation rows and charge-sync audit rows carry the details).
          await audit(tx, actorOf(ctx), { action: "transport.rollover", entityType: "AcademicSession", entityId: to.id, after: { fromSessionId: from.id, startOn, batch: result.batches + 1, copied: c.copy, skipped: c.skip, allocationIds: created } });
          return planned;
        },
        { timeout: 60_000 },
      );
      result.batches += 1;
      for (const i of items) {
        if (i.outcome === "COPY") result.copied += 1;
        else {
          result.skipped += 1;
          result.skippedRows.push(rowOf(i, codes));
        }
      }
    } catch (e) {
      if (isTransactionBusy(e)) throw new ServiceBusyError(`Busy after ${result.copied} student${result.copied === 1 ? "" : "s"} were copied. Run the rollover again to continue — nobody is copied twice.`);
      if (isUniqueViolationOf(e, LIVE_KEY)) throw new ConflictError(`Someone gave a student transport in the next session while the rollover ran (after ${result.copied} were copied). Run it again to continue.`);
      throw e;
    }
  }
  return result;
}

/** Sessions for the rollover form: source = any, target = a later session that is not closed. */
export async function rolloverSessions(ctx: AuthContext) {
  assertTransportManage(ctx);
  const rows = await prisma.academicSession.findMany({ orderBy: { startDate: "desc" }, take: 20, select: { id: true, name: true, status: true, startDate: true } });
  return rows.map((r) => ({ id: r.id, name: r.name, status: r.status, startDate: iso(r.startDate) }));
}
