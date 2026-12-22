import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Prisma } from "@/generated/prisma/client";

/**
 * Owner rule (2026-12-16, after KI-125; integration remediation approved 2026-12-20): an integration suite deletes
 * ONLY rows its own run created, by exact id. This is the run's ledger.
 *
 * - `RunLedger.begin` takes the run start from the DATABASE clock (`now()`), so "created in this run" can be checked
 *   against `created_at`, which the database fills in the same clock.
 * - A suite records every id it creates (`record`) the moment the create returns. The ledger is written to a
 *   git-ignored file after every record, so an interrupted run leaves a readable list of what it created.
 * - `finish` removes the file when everything was removed; otherwise the file stays with status "incomplete". A later
 *   run NEVER deletes another run's rows: leftovers are reported (`listLedgerFiles`) and removed only through a manifest
 *   the owner approves (as KI-120).
 * - No database row is written here; the only SQL is `SELECT now()`.
 */
export const LEDGER_DIR = "playwright/.cache/integration-ledgers";

/** Run ids as the suites build them: a short letter prefix + base-36 time (e.g. `hr` + `mj0k3x1a`). */
const RUN_RE = /^[a-z]{1,6}[0-9a-z]{6,14}$/;
const SUITE_RE = /^[a-z0-9-]{1,60}$/;
const TABLE_RE = /^[a-z][a-z0-9_]*$/;
/** App ids (cuid2, 24 chars) and fixture ids are lowercase alphanumerics; anything else is refused. */
const ID_RE = /^[a-z0-9]{8,40}$/;

/**
 * The calls the cleanup needs. Prisma in the suites; PGlite in the offline unit tests. `transaction` (optional) runs
 * `fn` in one transaction — needed only for the schema-guarded fee tables (run-closure.ts).
 */
export type SqlRunner = {
  rows: <T = Record<string, unknown>>(q: Prisma.Sql) => Promise<T[]>;
  exec: (q: Prisma.Sql) => Promise<number>;
  transaction?: <T>(fn: (tx: SqlRunner) => Promise<T>) => Promise<T>;
};

type RawClient = { $queryRaw: <T>(q: Prisma.Sql) => Promise<T>; $executeRaw: (q: Prisma.Sql) => Promise<number> };
type TxCapable = RawClient & { $transaction: <T>(fn: (tx: RawClient) => Promise<T>, opts?: { timeout?: number; maxWait?: number }) => Promise<T> };
/**
 * Transaction support is detected by READING `$transaction`, never with `"$transaction" in client`: the app client
 * (`@/lib/db`) is a lazy Proxy with only a `get` trap, so the `in` operator asks its empty target and always answers
 * false (KI-118 Stage 2, 2026-12-22: every fee suite's cleanup stopped with "needs a transaction-capable runner").
 * The method is bound to the client, as the Proxy's own get trap binds it.
 */
function txMethod(client: RawClient | TxCapable): TxCapable["$transaction"] | null {
  const fn: unknown = Reflect.get(client, "$transaction");
  return typeof fn === "function" ? (fn.bind(client) as TxCapable["$transaction"]) : null;
}
export function prismaRunner(prisma: RawClient | TxCapable): SqlRunner {
  const base: SqlRunner = { rows: <T,>(q: Prisma.Sql) => prisma.$queryRaw<T[]>(q), exec: (q: Prisma.Sql) => prisma.$executeRaw(q) };
  const tx = txMethod(prisma);
  if (tx) base.transaction = (fn) => tx((inner) => fn(prismaRunner(inner)), { timeout: 60_000, maxWait: 20_000 });
  return base;
}

export interface LedgerFile {
  run: string;
  suite: string;
  /** ISO time from the database clock. */
  startedAt: string;
  status: "open" | "incomplete";
  rows: Record<string, string[]>;
  /** For an incomplete run: rows still present per table, and why the cleanup stopped. */
  remaining?: Record<string, number>;
  stoppedBecause?: string;
}

export class RunLedger {
  private readonly rows: Record<string, string[]> = {};
  private status: LedgerFile["status"] = "open";

  private constructor(
    readonly run: string,
    readonly suite: string,
    /** Database clock at the start of the run. Rows created before it are never this run's. */
    readonly startedAt: Date,
    readonly file: string,
  ) {}

  static async begin(db: SqlRunner, run: string, suite: string, dir: string = LEDGER_DIR): Promise<RunLedger> {
    if (!RUN_RE.test(run)) throw new Error(`run-ledger: malformed run id "${run}"`);
    if (!SUITE_RE.test(suite)) throw new Error(`run-ledger: malformed suite name "${suite}"`);
    const [row] = await db.rows<{ now: Date }>(Prisma.sql`SELECT now() AS now`);
    if (!row || !(row.now instanceof Date) || Number.isNaN(row.now.getTime())) throw new Error("run-ledger: the database clock could not be read");
    const ledger = new RunLedger(run, suite, row.now, join(dir, `${suite}-${run}.json`));
    if (existsSync(ledger.file)) throw new Error(`run-ledger: a ledger for run ${run} already exists`);
    ledger.persist();
    return ledger;
  }

  /**
   * A ledger that exists only in memory and is never written to disk: the KI-118 dry run uses it to plan, read-only, the
   * removal of a leftover run's rows from that run's own start time. It can't be finished (nothing is ever executed).
   */
  static forReview(run: string, suite: string, startedAt: Date, rows: Record<string, readonly string[]>): RunLedger {
    if (!RUN_RE.test(run)) throw new Error(`run-ledger: malformed run id "${run}"`);
    if (!SUITE_RE.test(suite)) throw new Error(`run-ledger: malformed suite name "${suite}"`);
    if (Number.isNaN(startedAt.getTime())) throw new Error("run-ledger: invalid start time");
    const ledger = new RunLedger(run, suite, startedAt, "");
    for (const [table, ids] of Object.entries(rows)) ledger.record(table, ...ids);
    return ledger;
  }

  /** Records ids of `table` created by this run (null / undefined ignored, duplicates kept once). Returns the ids added. */
  record(table: string, ...ids: (string | null | undefined)[]): string[] {
    if (!TABLE_RE.test(table)) throw new Error(`run-ledger: bad table name "${table}"`);
    const list = (this.rows[table] ??= []);
    const added: string[] = [];
    for (const id of ids) {
      if (id === null || id === undefined) continue;
      if (typeof id !== "string" || !ID_RE.test(id)) throw new Error(`run-ledger: refusing a malformed id for ${table}`);
      if (!list.includes(id)) {
        list.push(id);
        added.push(id);
      }
    }
    if (added.length) this.persist();
    return added;
  }

  ids(table: string): string[] {
    return [...(this.rows[table] ?? [])];
  }

  snapshot(): LedgerFile {
    return { run: this.run, suite: this.suite, startedAt: this.startedAt.toISOString(), status: this.status, rows: Object.fromEntries(Object.entries(this.rows).map(([k, v]) => [k, [...v]])) };
  }

  /** Everything removed → the ledger file is deleted. Otherwise it stays, marked incomplete, for the owner to review. */
  finish(outcome: { remaining: Record<string, number>; stoppedBecause?: string }): void {
    if (!this.file) throw new Error("run-ledger: a review ledger is never finished (it plans only)");
    const left = Object.fromEntries(Object.entries(outcome.remaining).filter(([, n]) => n > 0));
    if (Object.keys(left).length === 0 && !outcome.stoppedBecause) {
      rmSync(this.file, { force: true });
      rmSync(`${this.file}.tmp`, { force: true });
      return;
    }
    this.status = "incomplete";
    this.persist({ remaining: left, ...(outcome.stoppedBecause ? { stoppedBecause: outcome.stoppedBecause.slice(0, 500) } : {}) });
  }

  private persist(extra: Partial<LedgerFile> = {}): void {
    if (!this.file) return; // review ledger: memory only
    mkdirSync(this.file.slice(0, Math.max(this.file.lastIndexOf("/"), this.file.lastIndexOf("\\"))), { recursive: true });
    writeFileSync(`${this.file}.tmp`, JSON.stringify({ ...this.snapshot(), ...extra }), { encoding: "utf8" });
    renameSync(`${this.file}.tmp`, this.file);
  }
}

/** Validates a ledger read from disk (report only: nothing is ever deleted from another run's ledger). */
export function validateLedgerFile(value: unknown): { ledger: LedgerFile } | { error: string } {
  if (!value || typeof value !== "object" || Array.isArray(value)) return { error: "ledger is not an object" };
  const v = value as Partial<LedgerFile>;
  if (typeof v.run !== "string" || !RUN_RE.test(v.run)) return { error: "run id missing or malformed" };
  if (typeof v.suite !== "string" || !SUITE_RE.test(v.suite)) return { error: "suite missing or malformed" };
  if (typeof v.startedAt !== "string" || Number.isNaN(Date.parse(v.startedAt))) return { error: "start time missing" };
  if (v.status !== "open" && v.status !== "incomplete") return { error: "status missing" };
  if (!v.rows || typeof v.rows !== "object" || Array.isArray(v.rows)) return { error: "rows missing" };
  for (const [table, ids] of Object.entries(v.rows)) {
    if (!TABLE_RE.test(table)) return { error: `bad table name: ${table}` };
    if (!Array.isArray(ids) || ids.some((id) => typeof id !== "string" || !ID_RE.test(id))) return { error: `bad ids for ${table}` };
  }
  return { ledger: v as LedgerFile };
}

/** Ledgers left by earlier runs (open = interrupted, incomplete = cleanup stopped). Read-only report. */
export function listLedgerFiles(dir: string = LEDGER_DIR): { file: string; ledger?: LedgerFile; error?: string; rows: number }[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .sort()
    .map((f) => {
      const file = join(dir, f);
      try {
        const r = validateLedgerFile(JSON.parse(readFileSync(file, "utf8")));
        return "error" in r ? { file, error: r.error, rows: 0 } : { file, ledger: r.ledger, rows: Object.values(r.ledger.rows).reduce((n, ids) => n + ids.length, 0) };
      } catch {
        return { file, error: "unreadable", rows: 0 };
      }
    });
}
