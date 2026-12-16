import { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import { audit, type AuditActor } from "@/lib/audit";
import { toCsv } from "@/lib/csv";
import { ConflictError, ForbiddenError, NotFoundError } from "@/lib/errors";
import { moneyString, sumMoney } from "@/lib/money";
import { authorizeExport, authorize, hasPermission, scopeFor, type AuthContext } from "@/lib/rbac/authorize";
import { sessionFacts } from "@/modules/academic/academic.tx";
import { enrollmentSummary, lockStudentShared, sessionEnrollmentsOf } from "@/modules/students/enrollment-reads.tx";
import { resyncStudentChargesTx } from "./allocation-sync.tx";
import { listLeaverAllocations } from "./allocations.service";
import { getTransportDashboard } from "./transport-dashboard.service";
import { seatLimit, type TransportMode } from "./transport-rules";
import { assertTransportAssign, assertTransportRead, canManageTransport } from "./transport.policy";
import type { TransportReportQuery } from "./transport.schemas";
import { seatsTakenTx } from "./transport.tx";

/**
 * Phase 7A-M5 — transport reports (PHASE_7_PLAN row 7A-M5): seat utilization per route, riders per stop, the
 * transport-charge reconciliation, leavers who still hold an allocation, expiring documents; each as CSV.
 *
 * - Reads: `transport.read` (ALL). The reconciliation shows fee amounts, so it needs `transport.manage` (ALL — the
 *   people who set fares) or `fee.report` (ALL — the accountant who reconciles fees).
 * - CSV: also `export.run` (O33), formula-safe (`lib/csv`), ≤ 5,000 rows, audited with the report name, the filters
 *   (session id) and the row count — never the data. No guardian phones, DOB, addresses or licence numbers in any
 *   report (the manifest is the only place a phone appears, to permitted staff).
 * - Seats are counted exactly like the allocation check: LIVE allocations whose enrollment is ACTIVE.
 * - Reconciliation = the fees-owned charge planner run as a DRY RUN per student (no writes, no fee lock): every LIVE /
 *   ended allocation window × un-invoiced billable installment must have exactly one charge at the current fare, and
 *   every live un-invoiced TRANSPORT charge must be covered by an allocation. Anything the planner would create,
 *   remove or re-price is a mismatch — so the report and the sync can never disagree. Issued invoices are out of
 *   scope by design (never re-billed or credited, ADR-049). A closed session is not checked (its charges are final).
 */
const actorOf = (ctx: AuthContext): AuditActor => ({ userId: ctx.userId, label: ctx.username, ipHash: ctx.ipHash, requestId: ctx.requestId });
const MAX_RECONCILE = 2000;
const CHUNK = 100;
const MAX_CSV_ROWS = 5000;
const MODE_LABEL: Record<TransportMode, string> = { BOTH: "Pick-up and drop", PICKUP: "Pick-up only", DROP: "Drop only" };

export const canReconcileTransport = (ctx: AuthContext) => canManageTransport(ctx) || (hasPermission(ctx, "fee.report") && scopeFor(ctx, "fee.report") === "ALL" && !ctx.portal);
function assertReconcile(ctx: AuthContext) {
  assertTransportRead(ctx);
  if (!canReconcileTransport(ctx)) throw new ForbiddenError("You can't view the transport charge reconciliation.");
}

// ───────────────────────────── utilization and stops ─────────────────────────────

export async function transportUtilization(ctx: AuthContext, academicSessionId: string) {
  assertTransportRead(ctx);
  const routes = await prisma.transportRoute.findMany({
    where: { academicSessionId },
    orderBy: { code: "asc" },
    take: 100,
    select: { id: true, code: true, name: true, isActive: true, seatCap: true, vehicle: { select: { label: true, registrationNo: true, seatingCapacity: true } }, stops: { orderBy: { sequence: "asc" }, take: 100, select: { id: true, name: true, sequence: true, isActive: true } } },
  });
  const ids = routes.map((r) => r.id);
  const [taken, perStop] = await Promise.all([
    seatsTakenTx(prisma, ids),
    ids.length
      ? prisma.$queryRaw<{ stop_id: string; mode: TransportMode; n: number }[]>`
          SELECT st.stop_id, st.mode::text AS mode, count(*)::int AS n
            FROM student_transport st
            JOIN student_enrollment se ON se.student_id = st.student_id AND se.academic_session_id = st.academic_session_id
           WHERE st.route_id IN (${Prisma.join(ids)}) AND st.status = 'LIVE' AND se.status = 'ACTIVE'
           GROUP BY st.stop_id, st.mode`
      : Promise.resolve([]),
  ]);
  const stopCounts = new Map<string, { pickup: number; drop: number; riders: number }>();
  for (const r of perStop) {
    const c = stopCounts.get(r.stop_id) ?? { pickup: 0, drop: 0, riders: 0 };
    c.riders += r.n;
    if (r.mode !== "DROP") c.pickup += r.n;
    if (r.mode !== "PICKUP") c.drop += r.n;
    stopCounts.set(r.stop_id, c);
  }
  const rows = routes.map((r) => {
    const limit = seatLimit(r.vehicle?.seatingCapacity ?? null, r.seatCap);
    const t = taken.get(r.id) ?? { PICKUP: 0, DROP: 0 };
    const busiest = Math.max(t.PICKUP, t.DROP);
    return {
      id: r.id,
      code: r.code,
      name: r.name,
      isActive: r.isActive,
      vehicle: r.vehicle ? `${r.vehicle.label} (${r.vehicle.registrationNo})` : null,
      limit,
      pickup: t.PICKUP,
      drop: t.DROP,
      /** Busiest direction ÷ seats, whole percent; null without seats. */
      utilization: limit > 0 ? Math.round((busiest / limit) * 100) : null,
      free: limit > 0 ? { pickup: Math.max(0, limit - t.PICKUP), drop: Math.max(0, limit - t.DROP) } : null,
      stops: r.stops.map((s) => ({ id: s.id, name: s.name, sequence: s.sequence, isActive: s.isActive, ...(stopCounts.get(s.id) ?? { pickup: 0, drop: 0, riders: 0 }) })),
    };
  });
  const totals = rows.reduce((a, r) => ({ seats: a.seats + r.limit, pickup: a.pickup + r.pickup, drop: a.drop + r.drop }), { seats: 0, pickup: 0, drop: 0 });
  return { rows, totals };
}

// ───────────────────────────── charge reconciliation ─────────────────────────────

export interface ReconciliationRow {
  studentId: string;
  fullName: string;
  studentCode: string;
  missing: number;
  extra: number;
  amountMissing: string;
  amountExtra: string;
}

export async function transportReconciliation(ctx: AuthContext, academicSessionId: string) {
  assertReconcile(ctx);
  const session = await prisma.$transaction((tx) => sessionFacts(tx, academicSessionId));
  if (session.status === "CLOSED") return { applicable: false as const, sessionName: session.name };
  // KI-117 (c): one bounded DISTINCT in SQL (Prisma's `distinct` + `take` would de-duplicate in memory over every row):
  // students with any allocation in the session, or a live un-invoiced TRANSPORT charge there.
  const ids = await prisma.$queryRaw<{ student_id: string }[]>`
    SELECT student_id FROM (
      SELECT st.student_id FROM student_transport st WHERE st.academic_session_id = ${academicSessionId}
      UNION
      SELECT c.student_id FROM student_fee_charge c
       WHERE c.academic_session_id = ${academicSessionId} AND c.source = 'TRANSPORT' AND c.deleted_at IS NULL
         AND NOT EXISTS (SELECT 1 FROM fee_invoice_item i WHERE i.charge_id = c.id)
    ) s ORDER BY student_id LIMIT ${MAX_RECONCILE + 1}`;
  const all = ids.map((r) => r.student_id);
  const truncated = all.length > MAX_RECONCILE;
  const students = all.slice(0, MAX_RECONCILE);
  const actor = actorOf(ctx);
  const found: Omit<ReconciliationRow, "fullName" | "studentCode">[] = [];
  for (let i = 0; i < students.length; i += CHUNK) {
    const chunk = students.slice(i, i + CHUNK);
    // Dry run: nothing written (the sync returns before any write or audit when dryRun is set), no fee lock.
    const results = await prisma.$transaction(
      async (tx) => {
        const out: { studentId: string; r: Awaited<ReturnType<typeof resyncStudentChargesTx>> }[] = [];
        for (const studentId of chunk) out.push({ studentId, r: await resyncStudentChargesTx(tx, actor, studentId, academicSessionId, { dryRun: true }) });
        return out;
      },
      { timeout: 60_000 },
    );
    for (const { studentId, r } of results) if (r.created || r.removed) found.push({ studentId, missing: r.created, extra: r.removed, amountMissing: r.amountAdded, amountExtra: r.amountRemoved });
  }
  const labels = await sessionEnrollmentsOf(
    prisma,
    academicSessionId,
    found.map((f) => f.studentId),
  );
  const rows: ReconciliationRow[] = found.map((f) => ({ ...f, fullName: labels.get(f.studentId)?.fullName ?? "—", studentCode: labels.get(f.studentId)?.studentCode ?? "" })).sort((a, b) => a.fullName.localeCompare(b.fullName, "en"));
  return {
    applicable: true as const,
    sessionName: session.name,
    checked: students.length,
    truncated,
    clean: students.length - rows.length,
    rows,
    totalMissing: moneyString(sumMoney(rows.map((r) => r.amountMissing))),
    totalExtra: moneyString(sumMoney(rows.map((r) => r.amountExtra))),
  };
}

/** Fix one mismatch: the same re-sync an allocation write runs (un-invoiced charges only). `transport.assign` (ALL). */
export async function resyncStudentTransportCharges(ctx: AuthContext, input: { studentId: string; academicSessionId: string }) {
  assertTransportAssign(ctx);
  return prisma.$transaction(async (tx) => {
    // Review L-4: the same student lock the other charge writers take; a real, not deleted student of this session.
    if (!(await lockStudentShared(tx, input.studentId))) throw new NotFoundError("Student not found.");
    if (!(await enrollmentSummary(tx, input.studentId, input.academicSessionId))) throw new NotFoundError("The student isn't enrolled in this session.");
    const r = await resyncStudentChargesTx(tx, actorOf(ctx), input.studentId, input.academicSessionId);
    await audit(tx, actorOf(ctx), { action: "transport.charges.resync", entityType: "Student", entityId: input.studentId, after: { academicSessionId: input.academicSessionId, ...r } });
    return r;
  });
}

// ───────────────────────────── CSV ─────────────────────────────

async function reportTable(ctx: AuthContext, q: TransportReportQuery): Promise<{ header: string[]; rows: (string | number | null)[][] }> {
  switch (q.report) {
    case "utilization": {
      const u = await transportUtilization(ctx, q.academicSessionId);
      return {
        header: ["Route", "Name", "Active", "Vehicle", "Seats", "Pick-up taken", "Drop taken", "Pick-up free", "Drop free", "Utilization %"],
        rows: u.rows.map((r) => [r.code, r.name, r.isActive ? "Yes" : "No", r.vehicle, r.limit, r.pickup, r.drop, r.free?.pickup ?? null, r.free?.drop ?? null, r.utilization]),
      };
    }
    case "stops": {
      const u = await transportUtilization(ctx, q.academicSessionId);
      return {
        header: ["Route", "Stop no.", "Stop", "Active", "Students", "Pick-up", "Drop"],
        rows: u.rows.flatMap((r) => r.stops.map((s) => [r.code, s.sequence, s.name, s.isActive ? "Yes" : "No", s.riders, s.pickup, s.drop])),
      };
    }
    case "reconciliation": {
      const rec = await transportReconciliation(ctx, q.academicSessionId);
      if (!rec.applicable) return { header: ["Note"], rows: [["The session is closed; its transport charges are final."]] };
      const rows: (string | number | null)[][] = rec.rows.map((r) => [r.studentCode, r.fullName, r.missing, r.amountMissing, r.extra, r.amountExtra]);
      // KI-117 (b): a truncated check says so in the file, not only on the page — first, where a reader sees it (review I-1).
      if (rec.truncated) rows.unshift([null, `PARTIAL: only the first ${MAX_RECONCILE} students were checked`, null, null, null, null]);
      return { header: ["Student ID", "Name", "Charges missing", "Amount missing", "Charges extra", "Amount extra"], rows };
    }
    case "leavers": {
      const l = await listLeaverAllocations(ctx, q.academicSessionId);
      return { header: ["Student ID", "Name", "Route", "Transport from", "Left on"], rows: l.map((r) => [r.studentCode, r.fullName, r.routeCode, r.startOn, r.leftOn]) };
    }
    case "documents": {
      const d = await getTransportDashboard(ctx);
      return {
        header: ["Kind", "Document", "Vehicle / crew", "Expires on", "Days left", "State"],
        rows: [
          ...d.expiring.map((e) => [e.kind === "LICENCE" ? "Driving licence" : "Vehicle document", e.title, e.subject, e.expiresOn, e.daysLeft, e.state]),
          ...d.missing.flatMap((m) => m.types.map((t) => ["Vehicle document", t, m.vehicle, null, null, "MISSING"])),
        ],
      };
    }
  }
}

export const REPORT_FILE: Record<TransportReportQuery["report"], string> = { utilization: "seat-utilization", stops: "stop-counts", reconciliation: "charge-reconciliation", leavers: "leavers", documents: "expiring-documents" };
export { MODE_LABEL };

export async function exportTransportReport(ctx: AuthContext, q: TransportReportQuery): Promise<{ csv: string; rows: number; fileName: string }> {
  authorizeExport(ctx);
  assertTransportRead(ctx);
  const t = await reportTable(ctx, q);
  if (t.rows.length > MAX_CSV_ROWS) throw new ConflictError(`This report has more than ${MAX_CSV_ROWS} rows; it can't be exported in one file.`);
  const csv = toCsv(t.header, t.rows);
  await prisma.$transaction((tx) => audit(tx, actorOf(ctx), { action: "transport_report.export", entityType: "TransportReport", entityId: q.report, after: { report: q.report, filters: { academicSessionId: q.academicSessionId }, rows: t.rows.length, format: "csv" } }));
  return { csv, rows: t.rows.length, fileName: `transport-${REPORT_FILE[q.report]}-${new Date().toISOString().slice(0, 10)}.csv` };
}
