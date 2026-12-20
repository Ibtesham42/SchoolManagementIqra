import { Prisma } from "@/generated/prisma/client";
import { audit } from "@/lib/audit";
import { prisma } from "@/lib/db";

/**
 * Phase 8C-M3 — the enquiry retention purge (P8-O4, approved 2026-12-17; PHASE_8_PLAN §2.6a, implemented as specified).
 *
 * NOT SCHEDULED, NOT ACTIVATED: nothing in the app calls `runEnquiryRetentionPurge` (no cron step, no route, no action).
 * Running it against Test or Production needs a separate owner approval naming the environment.
 *
 * Deletes ONLY `admission_enquiry` rows with status CLOSED whose `closed_at` is older than 12 months by the DATABASE
 * clock, plus the inbox alerts of exactly those enquiries (`notification.dedupe_key = 'enquiry:<id>'`). NEW and
 * CONTACTED rows are never deleted; a reopened enquiry has `closed_at` NULL (CHECK `admission_enquiry_closed`).
 * audit_log is never touched apart from one appended summary row (count and cutoff — no personal data).
 *
 * Safeguards, in order, inside ONE transaction:
 *   1. read the database's `now()` and the cutoff `now() - interval '12 months'`; refuse unless the cutoff is at least
 *      365 days before `now()` (guards against a clock or interval mistake);
 *   2. dry run: the transaction is READ ONLY (Postgres refuses any write) and only counts are returned;
 *   3. select at most 500 ids FOR UPDATE SKIP LOCKED with the full predicate;
 *   4. delete those enquiries' alerts by exact key;
 *   5. delete the enquiries by `id = ANY(ids)` with the full predicate REPEATED; the deleted count must equal the
 *      selected count, otherwise the whole transaction rolls back (PurgeStopped);
 *   6. append the summary audit row.
 * The SQL is defined once (Prisma.sql templates) and run through `$queryRaw` in the app — the offline test runs the same
 * statements on an in-memory Postgres with every migration applied.
 */
export const PURGE_MAX_BATCH = 500;
export const MIN_RETENTION_DAYS = 365;
const DAY_MS = 86_400_000;

export class PurgeStopped extends Error {
  override name = "PurgeStopped";
}

/** The SQL of the purge — shared by the app and the offline test. */
export const PURGE_SQL = {
  clock: () => Prisma.sql`SELECT now() AS db_now, now() - interval '12 months' AS cutoff`,
  readOnly: () => Prisma.sql`SET TRANSACTION READ ONLY`,
  countDue: (cutoff: Date) => Prisma.sql`SELECT count(*)::int AS n FROM admission_enquiry WHERE status = 'CLOSED' AND closed_at IS NOT NULL AND closed_at < ${cutoff}`,
  selectDue: (cutoff: Date, limit: number) => Prisma.sql`
    SELECT id FROM admission_enquiry
    WHERE status = 'CLOSED' AND closed_at IS NOT NULL AND closed_at < ${cutoff}
    ORDER BY closed_at, id
    LIMIT ${limit}
    FOR UPDATE SKIP LOCKED`,
  deleteAlerts: (keys: string[]) => Prisma.sql`DELETE FROM notification WHERE dedupe_key = ANY(${keys}::text[]) RETURNING id`,
  deleteDue: (ids: string[], cutoff: Date) => Prisma.sql`
    DELETE FROM admission_enquiry
    WHERE id = ANY(${ids}::text[]) AND status = 'CLOSED' AND closed_at IS NOT NULL AND closed_at < ${cutoff}
    RETURNING id`,
} as const;

/** Pure: is this cutoff far enough in the past? (12 months is 365 or 366 days, so a real cutoff always passes.) */
export function cutoffIsSafe(dbNow: Date, cutoff: Date): boolean {
  return Number.isFinite(dbNow.getTime()) && Number.isFinite(cutoff.getTime()) && dbNow.getTime() - cutoff.getTime() >= MIN_RETENTION_DAYS * DAY_MS;
}

/** Pure: the batch size actually used (1…500; anything else → 500). */
export function purgeBatch(requested: unknown): number {
  return Number.isInteger(requested) && (requested as number) >= 1 && (requested as number) <= PURGE_MAX_BATCH ? (requested as number) : PURGE_MAX_BATCH;
}

/** Runs statements inside the caller's transaction: `rows` for statements that return rows, `exec` for the rest. */
export type PurgeRunner = { rows: <T = Record<string, unknown>>(q: Prisma.Sql) => Promise<T[]>; exec: (q: Prisma.Sql) => Promise<unknown> };

export type PurgeResult =
  | { dryRun: true; cutoff: Date; due: number }
  | { dryRun: false; cutoff: Date; due: number; deleted: number; alertsDeleted: number; deletedIds: string[] };

/**
 * The purge steps, inside a transaction the CALLER opened (`run` executes statements in it). For a dry run, the caller
 * must call this as the transaction's first work (SET TRANSACTION READ ONLY must come first).
 */
export async function purgeClosedEnquiriesTx(db: PurgeRunner, opts: { dryRun: boolean; batch?: number }): Promise<PurgeResult> {
  if (opts.dryRun) await db.exec(PURGE_SQL.readOnly());
  const [clock] = await db.rows<{ db_now: Date; cutoff: Date }>(PURGE_SQL.clock());
  const dbNow = new Date(clock!.db_now);
  const cutoff = new Date(clock!.cutoff);
  if (!cutoffIsSafe(dbNow, cutoff)) throw new PurgeStopped(`Refused: the cutoff ${cutoff.toISOString()} is less than ${MIN_RETENTION_DAYS} days before the database time ${dbNow.toISOString()}. Nothing was deleted.`);
  const [{ n: due } = { n: 0 }] = await db.rows<{ n: number }>(PURGE_SQL.countDue(cutoff));
  if (opts.dryRun) return { dryRun: true, cutoff, due: Number(due) };

  const ids = (await db.rows<{ id: string }>(PURGE_SQL.selectDue(cutoff, purgeBatch(opts.batch)))).map((r) => r.id);
  if (ids.length === 0) return { dryRun: false, cutoff, due: Number(due), deleted: 0, alertsDeleted: 0, deletedIds: [] };
  const alerts = await db.rows<{ id: string }>(PURGE_SQL.deleteAlerts(ids.map((id) => `enquiry:${id}`)));
  const deleted = (await db.rows<{ id: string }>(PURGE_SQL.deleteDue(ids, cutoff))).map((r) => r.id);
  if (deleted.length !== ids.length || deleted.some((id) => !ids.includes(id))) {
    throw new PurgeStopped(`Stopped: selected ${ids.length} enquiries but the guarded delete matched ${deleted.length}. The transaction is rolled back; nothing was deleted.`);
  }
  return { dryRun: false, cutoff, due: Number(due), deleted: deleted.length, alertsDeleted: alerts.length, deletedIds: deleted };
}

/**
 * App entry point (NOT wired to anything — see the header). One transaction: the purge steps, then the summary audit row
 * in the same transaction. A dry run writes nothing (read-only transaction, no audit row).
 */
export async function runEnquiryRetentionPurge(opts: { dryRun: boolean; batch?: number }): Promise<Omit<PurgeResult, "deletedIds">> {
  return prisma.$transaction(
    async (tx) => {
      const db: PurgeRunner = { rows: (q) => tx.$queryRaw(q), exec: (q) => tx.$executeRaw(q) };
      const r = await purgeClosedEnquiriesTx(db, opts);
      if (!r.dryRun && r.deleted > 0) {
        await audit(tx, { userId: null, label: "enquiry retention" }, { action: "enquiry.purge", entityType: "AdmissionEnquiry", after: { deleted: r.deleted, alertsDeleted: r.alertsDeleted, cutoff: r.cutoff.toISOString(), retentionMonths: 12 } });
      }
      if (r.dryRun) return { dryRun: true as const, cutoff: r.cutoff, due: r.due };
      const { deletedIds: _ids, ...summary } = r;
      return summary;
    },
    { timeout: 30_000, maxWait: 10_000 },
  );
}
