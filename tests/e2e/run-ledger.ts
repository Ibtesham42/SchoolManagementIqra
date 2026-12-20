import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";

/**
 * Owner rule (2026-12-16, after KI-125): the e2e teardown deletes ONLY what the current run created, by exact id.
 *
 * Every run gets a random run id (8 hex). Every row global-setup creates gets an id `e2e<runId><12 hex>` (23
 * characters, still FIXTURE_ID_RE; the app's cuid2 ids are 24) and is recorded in this run's ledger, written to
 * playwright/.cache (git-ignored). Accounts also carry the run id in the username (`e2e-<runId>-…`).
 * global-teardown deletes a row only if it is in the ledger AND carries the run id (two independent markers), or if it
 * references such a row / was created by one of this run's accounts (run-cleanup.ts). Rows of earlier runs (another
 * run id, or no ledger) are never eligible: an interrupted run's leftovers are preserved and reported, not deleted.
 */
export const LEDGER_FILE = "playwright/.cache/e2e-run-ledger.json";

const RUN_ID_RE = /^[0-9a-f]{8}$/;

export interface RunLedger {
  runId: string;
  startedAt: string;
  /** Account (user) ids created by global-setup. */
  accounts: string[];
  /** Other fixture rows: table → exact ids. */
  rows: Record<string, string[]>;
}

export function newRunId(): string {
  return randomBytes(4).toString("hex");
}

/** True only for an id minted for `runId` by runFixtureId. */
export function isRunId(id: string, runId: string): boolean {
  return RUN_ID_RE.test(runId) && typeof id === "string" && id.length === 23 && id.startsWith(`e2e${runId}`) && /^[0-9a-f]{12}$/.test(id.slice(11));
}

/** Username prefix of this run's accounts. */
export const runUsernamePrefix = (runId: string) => `e2e-${runId}-`;

/** Records ids while global-setup creates the run's rows (inside its transaction). */
export class LedgerBuilder {
  readonly runId: string;
  readonly startedAt = new Date().toISOString();
  private readonly accounts: string[] = [];
  private readonly rows: Record<string, string[]> = {};

  constructor(runId: string = newRunId()) {
    if (!RUN_ID_RE.test(runId)) throw new Error("bad run id");
    this.runId = runId;
  }

  /** A new run-scoped id for a row of `table`, recorded in the ledger. */
  id(table: string): string {
    const id = `e2e${this.runId}${randomBytes(6).toString("hex")}`;
    (this.rows[table] ??= []).push(id);
    return id;
  }

  /** A new run-scoped account id, recorded in the ledger. */
  accountId(): string {
    const id = `e2e${this.runId}${randomBytes(6).toString("hex")}`;
    this.accounts.push(id);
    return id;
  }

  username(suffix: string): string {
    return `${runUsernamePrefix(this.runId)}${suffix}`;
  }

  toJSON(): RunLedger {
    return { runId: this.runId, startedAt: this.startedAt, accounts: [...this.accounts], rows: Object.fromEntries(Object.entries(this.rows).map(([k, v]) => [k, [...v]])) };
  }
}

/**
 * Validates a ledger read from disk. Returns null (and the reason) unless it is well-formed and EVERY id carries the
 * ledger's own run id — a tampered or mixed ledger makes the teardown stop without deleting anything.
 */
export function validateLedger(value: unknown): { ledger: RunLedger } | { error: string } {
  if (!value || typeof value !== "object") return { error: "ledger is not an object" };
  const v = value as Partial<RunLedger>;
  if (typeof v.runId !== "string" || !RUN_ID_RE.test(v.runId)) return { error: "ledger run id missing or malformed" };
  if (typeof v.startedAt !== "string" || Number.isNaN(Date.parse(v.startedAt))) return { error: "ledger start time missing" };
  if (!Array.isArray(v.accounts) || !v.rows || typeof v.rows !== "object" || Array.isArray(v.rows)) return { error: "ledger lists missing" };
  const runId = v.runId;
  const bad = [...v.accounts, ...Object.values(v.rows).flatMap((ids) => (Array.isArray(ids) ? ids : [null]))].filter((id) => typeof id !== "string" || !isRunId(id, runId));
  if (bad.length) return { error: `${bad.length} ledger id(s) do not belong to run ${runId}` };
  for (const table of Object.keys(v.rows)) if (!/^[a-z_]+$/.test(table)) return { error: `bad table name in ledger: ${table}` };
  return { ledger: { runId, startedAt: v.startedAt, accounts: [...v.accounts], rows: v.rows as Record<string, string[]> } };
}

/** Written before global-setup commits (temp file, then renamed), so a committed run always has its ledger. */
export function writeLedger(ledger: RunLedger, file = LEDGER_FILE): void {
  mkdirSync(file.slice(0, file.lastIndexOf("/")), { recursive: true });
  writeFileSync(`${file}.tmp`, JSON.stringify(ledger), { encoding: "utf8" });
  renameSync(`${file}.tmp`, file);
}

export function readLedgerFile(file = LEDGER_FILE): { ledger: RunLedger } | { error: string } | null {
  if (!existsSync(file)) return null;
  try {
    return validateLedger(JSON.parse(readFileSync(file, "utf8")));
  } catch {
    return { error: "ledger file unreadable" };
  }
}

export function removeLedger(file = LEDGER_FILE): void {
  rmSync(file, { force: true });
  rmSync(`${file}.tmp`, { force: true });
}
