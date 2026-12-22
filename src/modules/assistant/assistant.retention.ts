import { Prisma } from "@/generated/prisma/client";
import { audit } from "@/lib/audit";
import { prisma } from "@/lib/db";

/**
 * Phase 9-M2 — the chat-log retention purge (P9-O7 proposal: 90 days; PHASE_9_PLAN).
 *
 * NOT SCHEDULED, NOT ACTIVATED: nothing in the app calls `runAssistantLogPurge` (no cron step, no route, no action) until
 * the owner confirms P9-O7. Running it against Test or Production needs a separate owner approval naming the environment.
 *
 * Deletes ONLY `assistant_message` rows whose `created_at` is older than 90 days by the DATABASE clock. Chat-log rows
 * hold no names or phone numbers (redacted before storage) and the IP only as an HMAC; no other table references them.
 * audit_log is never touched apart from one appended summary row (count and cutoff only).
 *
 * Safeguards, in order, inside ONE transaction (same design as the Phase 8 enquiry retention purge):
 *   1. read the database's `now()` and the cutoff `now() - interval '90 days'`; refuse unless the cutoff is at least
 *      90 days before `now()`;
 *   2. dry run: READ ONLY transaction, counts only;
 *   3. select at most `batch` ids (oldest first) FOR UPDATE SKIP LOCKED with the full predicate;
 *   4. delete by `id = ANY(ids)` with the predicate REPEATED; the count must equal the selection, else roll back.
 */
export const LOG_RETENTION_DAYS = 90;
export const LOG_PURGE_MAX_BATCH = 5000;
const DAY_MS = 86_400_000;

export class LogPurgeStopped extends Error {
  override name = "LogPurgeStopped";
}

/** The SQL of the purge — shared by the app and the offline test. */
export const LOG_PURGE_SQL = {
  clock: () => Prisma.sql`SELECT now() AS db_now, now() - interval '90 days' AS cutoff`,
  readOnly: () => Prisma.sql`SET TRANSACTION READ ONLY`,
  countDue: (cutoff: Date) => Prisma.sql`SELECT count(*)::int AS n FROM assistant_message WHERE created_at < ${cutoff}`,
  selectDue: (cutoff: Date, limit: number) => Prisma.sql`
    SELECT id FROM assistant_message
    WHERE created_at < ${cutoff}
    ORDER BY created_at, id
    LIMIT ${limit}
    FOR UPDATE SKIP LOCKED`,
  deleteDue: (ids: string[], cutoff: Date) => Prisma.sql`
    DELETE FROM assistant_message
    WHERE id = ANY(${ids}::text[]) AND created_at < ${cutoff}
    RETURNING id`,
} as const;

/** Pure: is the cutoff at least the retention period before the database time? */
export function logCutoffIsSafe(dbNow: Date, cutoff: Date): boolean {
  return Number.isFinite(dbNow.getTime()) && Number.isFinite(cutoff.getTime()) && dbNow.getTime() - cutoff.getTime() >= LOG_RETENTION_DAYS * DAY_MS;
}

/** Pure: the batch size actually used (1…5000; anything else → 5000). */
export function logPurgeBatch(requested: unknown): number {
  return Number.isInteger(requested) && (requested as number) >= 1 && (requested as number) <= LOG_PURGE_MAX_BATCH ? (requested as number) : LOG_PURGE_MAX_BATCH;
}

export type LogPurgeRunner = { rows: <T = Record<string, unknown>>(q: Prisma.Sql) => Promise<T[]>; exec: (q: Prisma.Sql) => Promise<unknown> };

export type LogPurgeResult = { dryRun: true; cutoff: Date; due: number } | { dryRun: false; cutoff: Date; due: number; deleted: number };

/** The purge steps inside a transaction the CALLER opened. For a dry run this must be the transaction's first work. */
export async function purgeAssistantLogTx(db: LogPurgeRunner, opts: { dryRun: boolean; batch?: number }): Promise<LogPurgeResult> {
  if (opts.dryRun) await db.exec(LOG_PURGE_SQL.readOnly());
  const [clock] = await db.rows<{ db_now: Date; cutoff: Date }>(LOG_PURGE_SQL.clock());
  const dbNow = new Date(clock!.db_now);
  const cutoff = new Date(clock!.cutoff);
  if (!logCutoffIsSafe(dbNow, cutoff)) throw new LogPurgeStopped(`Refused: the cutoff ${cutoff.toISOString()} is less than ${LOG_RETENTION_DAYS} days before the database time ${dbNow.toISOString()}. Nothing was deleted.`);
  const [{ n: due } = { n: 0 }] = await db.rows<{ n: number }>(LOG_PURGE_SQL.countDue(cutoff));
  if (opts.dryRun) return { dryRun: true, cutoff, due: Number(due) };
  const ids = (await db.rows<{ id: string }>(LOG_PURGE_SQL.selectDue(cutoff, logPurgeBatch(opts.batch)))).map((r) => r.id);
  if (ids.length === 0) return { dryRun: false, cutoff, due: Number(due), deleted: 0 };
  const deleted = (await db.rows<{ id: string }>(LOG_PURGE_SQL.deleteDue(ids, cutoff))).map((r) => r.id);
  const picked = new Set(ids);
  if (deleted.length !== ids.length || deleted.some((id) => !picked.has(id))) {
    throw new LogPurgeStopped(`Stopped: selected ${ids.length} chat-log rows but the guarded delete matched ${deleted.length}. The transaction is rolled back; nothing was deleted.`);
  }
  return { dryRun: false, cutoff, due: Number(due), deleted: deleted.length };
}

/** App entry point (NOT wired to anything — see the header). A dry run writes nothing; a real run appends one audit row. */
export async function runAssistantLogPurge(opts: { dryRun: boolean; batch?: number }): Promise<LogPurgeResult> {
  return prisma.$transaction(
    async (tx) => {
      const db: LogPurgeRunner = { rows: (q) => tx.$queryRaw(q), exec: (q) => tx.$executeRaw(q) };
      const r = await purgeAssistantLogTx(db, opts);
      if (!r.dryRun && r.deleted > 0) {
        await audit(tx, { userId: null, label: "assistant log retention" }, { action: "assistant.log_purge", entityType: "AssistantMessage", after: { deleted: r.deleted, cutoff: r.cutoff.toISOString(), retentionDays: LOG_RETENTION_DAYS } });
      }
      return r;
    },
    { timeout: 30_000, maxWait: 10_000 },
  );
}
