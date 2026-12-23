import { Prisma } from "@/generated/prisma/client";
import { ROLES } from "@/lib/rbac/catalog";
import type { RunLedger, SqlRunner } from "./run-ledger";

/**
 * Owner rule (2026-12-16, after KI-125): an integration test may delete only the synthetic rows ITS OWN run created.
 * Cleanup is by exact id only (no prefix or pattern deletes). Every step's ownership is proven for ALL steps before
 * anything is deleted; any doubt stops the cleanup with nothing deleted. A delete whose count differs from the plan
 * stops the remaining steps. audit_log is never touched (append-only, S-07). Rate-limit counters are left to expire.
 */
export interface CleanupStep {
  table: string;
  ids: readonly string[];
  /** How many of `ids` provably belong to this run (exist AND carry this run's marker / owner). */
  owned: (ids: string[]) => Promise<number>;
  remove: (ids: string[]) => Promise<{ count: number }>;
}

export class CleanupStopped extends Error {
  override name = "CleanupStopped";
}

export async function cleanupRun(run: string, steps: CleanupStep[]): Promise<Record<string, number>> {
  const plan = steps.map((s) => ({ ...s, ids: [...new Set(s.ids)] }));
  for (const s of plan) {
    if (!s.ids.length) continue;
    const n = await s.owned(s.ids);
    if (n !== s.ids.length) throw new CleanupStopped(`[cleanup ${run}] STOPPED before deleting anything: ${s.table}: ${s.ids.length - n} of ${s.ids.length} row(s) not provably from this run.`);
  }
  const removed: Record<string, number> = {};
  for (const s of plan) {
    removed[s.table] = 0;
    if (!s.ids.length) continue;
    const { count } = await s.remove(s.ids);
    removed[s.table] = count;
    if (count !== s.ids.length) throw new CleanupStopped(`[cleanup ${run}] STOPPED: ${s.table} removed ${count}, planned ${s.ids.length}; later steps not run. Removed so far: ${JSON.stringify(removed)}`);
  }
  process.stdout.write(`[cleanup ${run}] removed by exact id: ${JSON.stringify(removed)}\n`);
  return removed;
}

type Db = typeof import("@/lib/db").prisma;

/** Steps for this run's synthetic users: their sessions, role links, then the users (username marker `${run}-`). */
export async function userSteps(prisma: Db, run: string, userIds: readonly string[]): Promise<CleanupStep[]> {
  const uids = [...userIds];
  const sessions = (await prisma.session.findMany({ where: { userId: { in: uids } }, select: { id: true } })).map((s) => s.id);
  return [
    { table: "session", ids: sessions, owned: (ids) => prisma.session.count({ where: { id: { in: ids }, userId: { in: uids } } }), remove: (ids) => prisma.session.deleteMany({ where: { id: { in: ids } } }) },
    // One role link per synthetic user (created with the user); keyed by user id.
    { table: "user_role", ids: uids, owned: (ids) => prisma.userRole.count({ where: { userId: { in: ids }, user: { username: { startsWith: `${run}-` } } } }), remove: (ids) => prisma.userRole.deleteMany({ where: { userId: { in: ids } } }) },
    { table: "user", ids: uids, owned: (ids) => prisma.user.count({ where: { id: { in: ids }, username: { startsWith: `${run}-` } } }), remove: (ids) => prisma.user.deleteMany({ where: { id: { in: ids } } }) },
  ];
}

// ───────────────────────── Run-ledger cleanup (integration remediation, approved 2026-12-20) ─────────────────────────
//
// Every helper below builds its SQL from validated identifiers and EXACT id sets only: ownership is `column = ANY(set)`
// over ids this run owns, plus `created_at >= <run start>` (database clock) wherever the table has that column. A
// delete is always `DELETE … WHERE id = ANY(<the ids whose ownership was just proven>)`. There is no prefix, pattern,
// range or "everything in the session" delete anywhere, and no way to express one through these helpers.


/** One ownership condition: the row's `column` value is one of these exact, run-owned ids (or exact marker values). */
export interface Ownership {
  column: string;
  in: readonly string[];
}

const IDENT_RE = /^[a-z][a-z0-9_]*$/;
function ident(name: string): Prisma.Sql {
  if (!IDENT_RE.test(name)) throw new Error(`run-cleanup: bad identifier "${name}"`);
  return Prisma.raw(`"${name}"`);
}

const createdAtCache = new WeakMap<SqlRunner, Map<string, boolean>>();
/** Whether `table` has a `created_at` column (read from the catalog once per runner). */
export async function hasCreatedAt(db: SqlRunner, table: string): Promise<boolean> {
  let cache = createdAtCache.get(db);
  if (!cache) createdAtCache.set(db, (cache = new Map()));
  const hit = cache.get(table);
  if (hit !== undefined) return hit;
  ident(table);
  const rows = await db.rows<{ n: number | bigint }>(
    Prisma.sql`SELECT count(*)::int AS n FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = ${table} AND column_name = 'created_at'`,
  );
  const has = Number(rows[0]?.n ?? 0) === 1;
  cache.set(table, has);
  return has;
}

/** The WHERE conditions shared by discovery and the ownership proof (null = an empty set: nothing can match). */
async function ownershipSql(db: SqlRunner, ledger: RunLedger, table: string, ownership: readonly Ownership[]): Promise<Prisma.Sql[] | null> {
  const conds: Prisma.Sql[] = [];
  for (const o of ownership) {
    if (o.in.length === 0) return null;
    conds.push(Prisma.sql`${ident(o.column)} = ANY(${[...o.in]}::text[])`);
  }
  if (await hasCreatedAt(db, table)) conds.push(Prisma.sql`"created_at" >= ${ledger.startedAt}::timestamptz`);
  return conds;
}

/**
 * READ-ONLY: the exact ids of `table` rows that reference this run's rows by every ownership condition (and, where the
 * table has `created_at`, were created after the run started). For rows a service created whose ids the test never saw.
 */
export async function discoverIds(db: SqlRunner, ledger: RunLedger, table: string, ownership: readonly Ownership[]): Promise<string[]> {
  if (ownership.length === 0) throw new Error(`run-cleanup: discovering ${table} needs at least one ownership condition`);
  const conds = await ownershipSql(db, ledger, table, ownership);
  if (!conds) return [];
  const rows = await db.rows<{ id: string }>(Prisma.sql`SELECT "id" FROM ${ident(table)} WHERE ${Prisma.join(conds, " AND ")} ORDER BY "id"`);
  return rows.map((r) => r.id);
}

/**
 * A cleanup step for exact ids of `table`. Ownership = the ids exist AND match every condition AND (where the table has
 * `created_at`) were created after the run started. A table without `created_at` must name at least one condition, so
 * every step has a second marker besides the ledger. The delete is by id only.
 */
export async function idStep(db: SqlRunner, ledger: RunLedger, table: string, ids: readonly string[], ownership: readonly Ownership[] = []): Promise<CleanupStep> {
  const t = ident(table);
  if (ownership.length === 0 && !(await hasCreatedAt(db, table))) throw new Error(`run-cleanup: ${table} has no created_at; name an ownership condition`);
  return {
    table,
    ids,
    owned: async (list) => {
      const conds = await ownershipSql(db, ledger, table, ownership);
      if (!conds) return 0;
      const [r] = await db.rows<{ n: number }>(Prisma.sql`SELECT count(*)::int AS n FROM ${t} WHERE "id" = ANY(${list}::text[]) AND ${Prisma.join(conds, " AND ")}`);
      return Number(r?.n ?? 0);
    },
    remove: async (list) => ({ count: await db.exec(Prisma.sql`DELETE FROM ${t} WHERE "id" = ANY(${list}::text[])`) }),
  };
}

/**
 * A step that clears one reference column on this run's own rows (e.g. `user.employee_id` before the employee is
 * deleted, `employee.reports_to_id` between run employees). An UPDATE of exact ids, ownership proven like `idStep`.
 */
export async function clearColumnStep(db: SqlRunner, ledger: RunLedger, table: string, column: string, ids: readonly string[], ownership: readonly Ownership[] = []): Promise<CleanupStep> {
  const t = ident(table);
  const c = ident(column);
  if (ownership.length === 0 && !(await hasCreatedAt(db, table))) throw new Error(`run-cleanup: ${table} has no created_at; name an ownership condition`);
  return {
    table: `${table}.${column} (cleared)`,
    ids,
    owned: async (list) => {
      const conds = await ownershipSql(db, ledger, table, ownership);
      if (!conds) return 0;
      const [r] = await db.rows<{ n: number }>(Prisma.sql`SELECT count(*)::int AS n FROM ${t} WHERE "id" = ANY(${list}::text[]) AND ${Prisma.join(conds, " AND ")}`);
      return Number(r?.n ?? 0);
    },
    remove: async (list) => ({ count: await db.exec(Prisma.sql`UPDATE ${t} SET ${c} = NULL WHERE "id" = ANY(${list}::text[])`) }),
  };
}

/**
 * A step for a link table without an id column (e.g. `fee_concession_category`): its rows that belong to this run's own
 * parent rows (`column` = the parent's id). Ownership: the parent exists in `parentTable`, is one of these ids and was
 * created after the run started. Counted per parent, so a mismatch stops the cleanup. The delete is by the exact
 * parent ids only; place it BEFORE the parents' own step.
 */
export async function linkStep(db: SqlRunner, ledger: RunLedger, table: string, column: string, parentTable: string, parentIds: readonly string[]): Promise<CleanupStep> {
  const t = ident(table);
  const c = ident(column);
  const pt = ident(parentTable);
  if (!(await hasCreatedAt(db, parentTable))) throw new Error(`run-cleanup: link parent ${parentTable} needs created_at`);
  const withLinks = parentIds.length
    ? (await db.rows<{ p: string }>(Prisma.sql`SELECT DISTINCT ${c} AS p FROM ${t} WHERE ${c} = ANY(${[...parentIds]}::text[]) ORDER BY 1`)).map((r) => r.p)
    : [];
  return {
    table,
    ids: withLinks,
    owned: async (list) => {
      const [r] = await db.rows<{ n: number }>(
        Prisma.sql`SELECT count(DISTINCT l.${c})::int AS n FROM ${t} l JOIN ${pt} p ON p."id" = l.${c} WHERE l.${c} = ANY(${list}::text[]) AND p."created_at" >= ${ledger.startedAt}::timestamptz`,
      );
      return Number(r?.n ?? 0);
    },
    remove: async (list) => {
      const gone = await db.rows<{ p: string }>(Prisma.sql`DELETE FROM ${t} WHERE ${c} = ANY(${list}::text[]) RETURNING ${c} AS p`);
      return { count: new Set(gone.map((r) => r.p)).size };
    },
  };
}

/** Runs `fn` inside one transaction whose FIRST statement is the Super Admin guard lock (rule 17, ADR-025). */
export type LockedRunner = <T>(fn: (tx: SqlRunner) => Promise<T>) => Promise<T>;

type TxClient = RawClient & { $transaction: <T>(fn: (tx: RawClient) => Promise<T>) => Promise<T> };
type RawClient = { $queryRaw: <T>(q: Prisma.Sql) => Promise<T>; $executeRaw: (q: Prisma.Sql) => Promise<number> };
/**
 * For suites whose users include a Super Admin: role links and users are removed inside a transaction that first takes
 * `lockSuperAdminGuard` (passed in by the suite, so this file stays free of app imports for the offline unit tests).
 */
export function superAdminLocked<C extends TxClient>(prisma: C, lock: (tx: never) => Promise<void>): LockedRunner {
  return (fn) =>
    prisma.$transaction(async (tx) => {
      await lock(tx as never);
      return fn({ rows: <T,>(q: Prisma.Sql) => tx.$queryRaw<T[]>(q), exec: (q: Prisma.Sql) => tx.$executeRaw(q) });
    });
}

/**
 * Steps for this run's users (from the ledger): their login sessions, role links, then the users. Ownership: in the
 * ledger, created after the run started, and the username carries the run id exactly as the suite built it
 * (`${run}-<suffix>`; checked against the exact usernames read back, never with a pattern in a delete).
 * With `locked` (suites that create a Super Admin), the role-link and user deletes run under the Super Admin guard lock.
 */
export async function ledgerUserSteps(db: SqlRunner, ledger: RunLedger, opts: { locked?: LockedRunner } = {}): Promise<CleanupStep[]> {
  const inTx: LockedRunner = opts.locked ?? ((fn) => fn(db));
  const uids = ledger.ids("user");
  if (uids.length === 0) return [];
  const users = await db.rows<{ id: string; username: string }>(Prisma.sql`SELECT "id", "username" FROM "user" WHERE "id" = ANY(${uids}::text[]) AND "created_at" >= ${ledger.startedAt}::timestamptz`);
  const named = users.filter((u) => u.username.startsWith(`${ledger.run}-`));
  const ownUserIds = named.map((u) => u.id);
  const sessions = ownUserIds.length ? await db.rows<{ id: string }>(Prisma.sql`SELECT "id" FROM "session" WHERE "user_id" = ANY(${ownUserIds}::text[])`) : [];
  const usernameOwned: Ownership = { column: "username", in: named.map((u) => u.username) };
  const userStep = await idStep(db, ledger, "user", uids, [usernameOwned]);
  return [
    await idStep(db, ledger, "session", sessions.map((s) => s.id), [{ column: "user_id", in: ownUserIds }]),
    {
      // user_role has no id column: one link per synthetic user, keyed by the (proven) user id.
      table: "user_role",
      ids: ownUserIds,
      owned: async (list) => {
        const [r] = await db.rows<{ n: number }>(
          Prisma.sql`SELECT count(DISTINCT ur."user_id")::int AS n FROM "user_role" ur JOIN "user" u ON u."id" = ur."user_id" WHERE ur."user_id" = ANY(${list}::text[]) AND u."created_at" >= ${ledger.startedAt}::timestamptz AND u."username" = ANY(${[...usernameOwned.in]}::text[])`,
        );
        return Number(r?.n ?? 0);
      },
      // Reported as the number of distinct users whose links were removed, so it compares with the planned user ids.
      remove: (list) =>
        inTx(async (tx) => {
          const gone = await tx.rows<{ user_id: string }>(Prisma.sql`DELETE FROM "user_role" WHERE "user_id" = ANY(${list}::text[]) RETURNING "user_id"`);
          return { count: new Set(gone.map((r) => r.user_id)).size };
        }),
    },
    // Every ledger user is planned; one whose name or creation time doesn't match fails the ownership proof, which stops
    // the whole cleanup before anything is deleted (fail closed).
    { ...userStep, remove: (list) => inTx((tx) => tx.exec(Prisma.sql`DELETE FROM "user" WHERE "id" = ANY(${list}::text[])`).then((count) => ({ count }))) },
  ];
}

/** KI-125 (owner decision 2026-12-16): rows of these two cms-pages runs are retained and must never be deleted. */
export const KI125_RUN_IDS = ["cmspmxq1x8et", "cmspmxq1y4x7"] as const;

/** The exact ids of every KI-125 row a cleanup could reach (users, their sessions, pages, sections). Read-only. */
export async function retainedIds(db: SqlRunner): Promise<Set<string>> {
  const usernames = KI125_RUN_IDS.flatMap((r) => ROLES.filter((x) => x.key !== "SUPER_ADMIN").map((x) => `${r}-${x.key.toLowerCase()}`));
  const slugs = KI125_RUN_IDS.map((r) => `${r}-page`);
  const users = (await db.rows<{ id: string }>(Prisma.sql`SELECT "id" FROM "user" WHERE "username" = ANY(${usernames}::text[])`)).map((r) => r.id);
  const sessions = users.length ? (await db.rows<{ id: string }>(Prisma.sql`SELECT "id" FROM "session" WHERE "user_id" = ANY(${users}::text[])`)).map((r) => r.id) : [];
  const pages = (await db.rows<{ id: string }>(Prisma.sql`SELECT "id" FROM "cms_page" WHERE "slug" = ANY(${slugs}::text[])`)).map((r) => r.id);
  const sections = pages.length ? (await db.rows<{ id: string }>(Prisma.sql`SELECT "id" FROM "cms_section" WHERE "page_id" = ANY(${pages}::text[])`)).map((r) => r.id) : [];
  return new Set([...users, ...sessions, ...pages, ...sections]);
}

/**
 * The cleanup every converted suite runs in afterAll:
 *   1. refuse (delete nothing) if any planned id is a KI-125 row;
 *   2. `cleanupRun`: ownership of ALL steps proven first, then deletes leaves-first, stopping at the first mismatch;
 *   3. the ledger file is removed when every step removed what it planned, otherwise kept as "incomplete".
 * Rows the ledger recorded that are not in any step are reported as remaining (never deleted by a pattern instead).
 */
export async function protectedCleanup(db: SqlRunner, ledger: RunLedger, steps: CleanupStep[]): Promise<Record<string, number>> {
  const retained = await retainedIds(db);
  const hit = steps.filter((s) => s.ids.some((id) => retained.has(id))).map((s) => s.table);
  if (hit.length) {
    const reason = `KI-125 rows in the plan (${hit.join(", ")}); nothing deleted`;
    ledger.finish({ remaining: { planned: steps.reduce((n, s) => n + s.ids.length, 0) }, stoppedBecause: reason });
    throw new CleanupStopped(`[cleanup ${ledger.run}] STOPPED before deleting anything: ${reason}.`);
  }
  try {
    const removed = await cleanupRun(ledger.run, steps);
    const remaining: Record<string, number> = {};
    for (const [table, ids] of Object.entries(ledger.snapshot().rows)) {
      const covered = new Set(steps.filter((s) => s.table === table).flatMap((s) => [...s.ids]));
      const unplanned = ids.filter((id) => !covered.has(id));
      if (!unplanned.length) continue;
      // A row the suite deleted itself during a test is not left behind (KI-133): ask the database, by exact id.
      const [live] = await db.rows<{ n: number }>(Prisma.sql`SELECT count(*)::int AS n FROM ${ident(table)} WHERE "id" = ANY(${unplanned}::text[])`);
      const n = live ? Number(live.n) : unplanned.length;
      if (n) remaining[table] = n;
    }
    ledger.finish({ remaining });
    if (Object.keys(remaining).length) process.stdout.write(`[cleanup ${ledger.run}] recorded but not removed (kept for review): ${JSON.stringify(remaining)}\n`);
    return removed;
  } catch (e) {
    ledger.finish({ remaining: { unknown: 1 }, stoppedBecause: e instanceof Error ? e.message : "cleanup failed" });
    throw e;
  }
}

// ───────────────────────── Sequence counters created by this run ─────────────────────────
//
// sequence_counter has no created_at, so "created by this run" is proven by absence: a suite reads, BEFORE the work that
// may create them, which of its exact counter keys do not exist yet (integration files run one at a time). Only those
// keys may be removed afterwards, by exact key. A counter that already existed is never touched (never lowered).

const COUNTER_KEY_RE = /^[a-z_]+:[A-Za-z0-9 _:-]{1,60}$/;

/** READ-ONLY: which of these exact counter keys do not exist yet. Call before the work that may create them. */
export async function absentCounterKeys(db: SqlRunner, keys: readonly string[]): Promise<string[]> {
  for (const k of keys) if (!COUNTER_KEY_RE.test(k)) throw new Error(`run-cleanup: refusing a malformed counter key "${k}"`);
  if (keys.length === 0) return [];
  const present = new Set((await db.rows<{ key: string }>(Prisma.sql`SELECT "key" FROM "sequence_counter" WHERE "key" = ANY(${[...keys]}::text[])`)).map((r) => r.key));
  return keys.filter((k) => !present.has(k));
}

/** A step removing the counters this run created (keys from `absentCounterKeys`, taken before the run created them). */
export async function counterStep(db: SqlRunner, createdKeys: readonly string[]): Promise<CleanupStep> {
  for (const k of createdKeys) if (!COUNTER_KEY_RE.test(k)) throw new Error(`run-cleanup: refusing a malformed counter key "${k}"`);
  const live = createdKeys.length ? (await db.rows<{ key: string }>(Prisma.sql`SELECT "key" FROM "sequence_counter" WHERE "key" = ANY(${[...createdKeys]}::text[]) ORDER BY 1`)).map((r) => r.key) : [];
  return {
    table: "sequence_counter",
    ids: live,
    owned: async (list) => list.filter((k) => createdKeys.includes(k)).length,
    remove: async (list) => ({ count: await db.exec(Prisma.sql`DELETE FROM "sequence_counter" WHERE "key" = ANY(${list}::text[])`) }),
  };
}
