import { prisma, type Tx } from "@/lib/db";
import { audit, type AuditActor } from "@/lib/audit";
import { toCsv } from "@/lib/csv";
import { isTransactionBusy, isUniqueViolationOf } from "@/lib/db-errors";
import { ConflictError, ForbiddenError, ServiceBusyError, ValidationError } from "@/lib/errors";
import { tableDigest } from "@/lib/import/flow";
import { readTable, toXlsx } from "@/lib/import/tabular";
import type { AuthContext } from "@/lib/rbac/authorize";
import { lockSessionShared } from "@/modules/academic/academic.tx";
import { lockStudentsShared, sessionEnrollmentsByCodes } from "@/modules/students/enrollment-reads.tx";
import { resyncStudentChargesTx } from "./allocation-sync.tx";
import { planTransportImport, TRANSPORT_IMPORT_EXAMPLE, TRANSPORT_IMPORT_HEADER, transportImportLookups, type ImportRoute, type TransportImportPlan } from "./transport-import.rules";
import { seatLimit } from "./transport-rules";
import { canAssignTransport, canManageTransport } from "./transport.policy";
import { lockRoutesTx, seatsTakenTx, setLockTimeout } from "./transport.tx";

/**
 * Phase 7F-M3 — go-live transport allocation import (O31, ADR-056). Gate: `transport.manage` AND `transport.assign`,
 * both at ALL, never portal (a bulk allocation is a manager's job, like the rollover, and each row is an allocation).
 *
 * Preview checks the whole file (no writes). Confirm re-reads the SAME file (digest) and runs in batches of 25 rows,
 * one transaction each, like the rollover (R7: every allocation re-syncs the student's transport charges under the
 * school-wide fee-setup lock, which is held only per batch). Each batch takes the allocation lock order — students
 * FOR SHARE (id order) → session FOR SHARE → every route of the session FOR UPDATE (id order) → fees `lockFeeSetup`
 * (inside the sync) — and is RE-PLANNED under those locks with the seats counted there, so nothing overbooks. A batch
 * with a problem rolls back on its own; the batches before it stay (they're complete allocations). Idempotent: a
 * re-run skips students who already have transport in the session, so a file stopped half-way is simply run again.
 */
const actorOf = (ctx: AuthContext): AuditActor => ({ userId: ctx.userId, label: ctx.username, ipHash: ctx.ipHash, requestId: ctx.requestId });
const LIVE_KEY = { index: "student_transport_live_key", fields: ["student_id", "academic_session_id"] };
const BATCH = 25;
const MAX_ROUTES = 100;
const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const iso = (d: Date) => d.toISOString().slice(0, 10);
type Db = Tx | typeof prisma;

export const canImportTransport = (ctx: AuthContext) => canManageTransport(ctx) && canAssignTransport(ctx);
function assertImport(ctx: AuthContext) {
  if (!canImportTransport(ctx)) throw new ForbiddenError();
}

export async function transportImportTemplate(ctx: AuthContext, format: "csv" | "xlsx") {
  assertImport(ctx);
  const body = format === "csv" ? new TextEncoder().encode(toCsv([...TRANSPORT_IMPORT_HEADER], [[...TRANSPORT_IMPORT_EXAMPLE]])) : await toXlsx("Transport", TRANSPORT_IMPORT_HEADER, [[...TRANSPORT_IMPORT_EXAMPLE]]);
  return { body, fileName: `transport-allocations-template.${format}`, contentType: format === "csv" ? "text/csv; charset=utf-8" : XLSX };
}

/** Sessions that can take allocations (not closed), newest first. */
export async function transportImportSessions(ctx: AuthContext) {
  assertImport(ctx);
  const rows = await prisma.academicSession.findMany({ where: { status: { not: "CLOSED" } }, orderBy: { startDate: "desc" }, take: 10, select: { id: true, name: true } });
  return rows;
}

async function loadRoutes(db: Db, sessionId: string, onlyIds?: readonly string[]): Promise<ImportRoute[]> {
  const routes = await db.transportRoute.findMany({
    where: { academicSessionId: sessionId, ...(onlyIds ? { id: { in: [...onlyIds] } } : {}) },
    orderBy: { code: "asc" },
    take: MAX_ROUTES + 1,
    select: { id: true, code: true, isActive: true, seatCap: true, vehicle: { select: { seatingCapacity: true } }, stops: { orderBy: { sequence: "asc" }, take: 100, select: { id: true, name: true, isActive: true } } },
  });
  if (routes.length > MAX_ROUTES) throw new ConflictError(`The session has more than ${MAX_ROUTES} routes; the import supports up to ${MAX_ROUTES}.`);
  const taken = await seatsTakenTx(db, routes.map((r) => r.id));
  return routes.map((r) => ({ id: r.id, code: r.code, isActive: r.isActive, limit: seatLimit(r.vehicle?.seatingCapacity ?? null, r.seatCap), taken: taken.get(r.id) ?? { PICKUP: 0, DROP: 0 }, stops: r.stops }));
}

async function plan(db: Db, sessionId: string, rows: string[][], codes: readonly string[], opts: { onlyRows?: ReadonlySet<number>; routeIds?: readonly string[] } = {}): Promise<TransportImportPlan> {
  const session = await db.academicSession.findUnique({ where: { id: sessionId }, select: { name: true, startDate: true, endDate: true, status: true } });
  if (!session) throw new ValidationError("Choose the academic session.", [{ path: "sessionId", message: "Unknown session." }]);
  const enrollments = await sessionEnrollmentsByCodes(db, sessionId, codes);
  const ids = [...enrollments.values()].map((e) => e.studentId);
  const [had, routes] = await Promise.all([
    // LIVE or ENDED — an allocation the office ended on purpose is never re-created by a re-run (rollover L-2).
    db.studentTransport.findMany({ where: { academicSessionId: sessionId, studentId: { in: ids } }, distinct: ["studentId"], select: { studentId: true } }),
    loadRoutes(db, sessionId, opts.routeIds),
  ]);
  return planTransportImport(rows, {
    session: { name: session.name, startDate: iso(session.startDate), endDate: iso(session.endDate), closed: session.status === "CLOSED" },
    enrollments,
    hasTransport: new Set(had.map((h) => h.studentId)),
    routes,
    onlyRows: opts.onlyRows,
  });
}

export async function previewTransportImport(ctx: AuthContext, input: { sessionId: string; bytes: Uint8Array; fileName: string }) {
  assertImport(ctx);
  const { format, rows } = await readTable(input.bytes, input.fileName);
  const p = await plan(prisma, input.sessionId, rows, transportImportLookups(rows).codes);
  return { format, plan: { fileProblem: p.fileProblem, problems: p.problems, counts: p.counts }, digest: tableDigest(rows), canConfirm: p.fileProblem === null && p.problems.length === 0 && p.allocations.length > 0 };
}

export interface TransportImportResult {
  allocations: number;
  skipped: number;
  batches: number;
}

/** `deps.batchSize` (tests only): smaller batches. */
export async function confirmTransportImport(ctx: AuthContext, input: { sessionId: string; digest: string; bytes: Uint8Array; fileName: string }, deps: { batchSize?: number } = {}): Promise<TransportImportResult> {
  assertImport(ctx);
  const { rows } = await readTable(input.bytes, input.fileName);
  if (tableDigest(rows) !== input.digest) throw new ConflictError("This is not the file you checked. Check it again before importing.");
  const look = transportImportLookups(rows);
  // Whole-file check first (no locks): a file with any problem imports nothing.
  const whole = await plan(prisma, input.sessionId, rows, look.codes);
  if (whole.fileProblem) throw new ValidationError(whole.fileProblem);
  if (whole.problems.length) throw new ConflictError(`The file has ${whole.problems.length} problem row(s) now. Check the file again.`);
  const result: TransportImportResult = { allocations: 0, skipped: 0, batches: 0 };
  const size = Math.min(BATCH, Math.max(1, Math.floor(deps.batchSize ?? BATCH)));
  for (let b = 0; b < look.rowNos.length; b += size) {
    const batchRows = look.rowNos.slice(b, b + size);
    const batchCodes = [...new Set(batchRows.map((r) => look.codeOfRow.get(r)!).filter(Boolean))];
    try {
      const c = await prisma.$transaction(
        async (tx) => {
          await setLockTimeout(tx);
          const known = await sessionEnrollmentsByCodes(tx, input.sessionId, batchCodes);
          await lockStudentsShared(tx, [...known.values()].map((e) => e.studentId)); // one statement, id order
          if ((await lockSessionShared(tx, input.sessionId)) === "CLOSED") throw new ConflictError("This academic session is closed.");
          const routeIds = (await tx.transportRoute.findMany({ where: { academicSessionId: input.sessionId }, orderBy: { id: "asc" }, take: MAX_ROUTES + 1, select: { id: true } })).map((r) => r.id);
          if (routeIds.length > MAX_ROUTES) throw new ConflictError(`The session has more than ${MAX_ROUTES} routes; the import supports up to ${MAX_ROUTES}.`);
          const locked = (await lockRoutesTx(tx, routeIds)).map((r) => r.id);
          const p = await plan(tx, input.sessionId, rows, batchCodes, { onlyRows: new Set(batchRows), routeIds: locked });
          if (p.fileProblem) throw new ValidationError(p.fileProblem);
          if (p.problems.length) {
            const first = p.problems[0]!;
            throw new ConflictError(`Row ${first.row}: ${first.message} (${result.allocations} allocation(s) were imported before this row; fix it and run the file again — nobody is allocated twice).`);
          }
          const created: string[] = [];
          for (const a of p.allocations) {
            const row = await tx.studentTransport.create({
              data: { studentId: a.studentId, academicSessionId: input.sessionId, routeId: a.routeId, stopId: a.stopId, mode: a.mode, startOn: new Date(`${a.startOn}T00:00:00.000Z`), createdById: ctx.userId },
              select: { id: true },
            });
            created.push(row.id);
            const charges = await resyncStudentChargesTx(tx, actorOf(ctx), a.studentId, input.sessionId);
            await audit(tx, actorOf(ctx), { action: "transport.allocation.create", entityType: "StudentTransport", entityId: row.id, after: { studentId: a.studentId, academicSessionId: input.sessionId, routeId: a.routeId, stopId: a.stopId, mode: a.mode, startOn: a.startOn, charges, source: "import" } });
          }
          // Ids and counts only — no names.
          await audit(tx, actorOf(ctx), { action: "transport.import", entityType: "AcademicSession", entityId: input.sessionId, after: { batch: result.batches + 1, rows: p.counts.rows, allocated: created.length, skipped: p.counts.skipped, allocationIds: created } });
          return p.counts;
        },
        { timeout: 60_000, maxWait: 10_000 },
      );
      result.batches += 1;
      result.allocations += c.allocations;
      result.skipped += c.skipped;
    } catch (e) {
      if (isTransactionBusy(e)) throw new ServiceBusyError(`Busy after ${result.allocations} allocation(s) were imported. Run the file again to continue — nobody is allocated twice.`);
      if (isUniqueViolationOf(e, LIVE_KEY)) throw new ConflictError(`Someone gave a student transport while the import ran (after ${result.allocations} were imported). Run the file again to continue.`);
      throw e;
    }
  }
  return result;
}
