/**
 * Daily encrypted backup of the Production database (docs/BACKUP_AND_RECOVERY.md). Read-only towards the database.
 * All side effects are injected (tests/unit/production-backup.test.ts). Messages never show values, names or addresses.
 *
 * One REPEATABLE READ, READ ONLY transaction, so every table is from the same moment. The file is written under a
 * temporary name, read back, decrypted and compared, and only then gets its real name; old backups go only after that.
 */
import { endpointOfUrl, IDENTITY_SQL, urlRedirectProblems, type DbIdentity } from "../../src/lib/db-target-guard";
import { checksum, restoreTables, type DrillClient } from "../backup-drill-core";
import { APP_TABLES_IN_FK_ORDER } from "../db-tables";
import { assertNoJsDates, assertReadOnly, decryptBackup, DrillError, encryptBackup, MIN_PASSPHRASE, resolveDrillPlan, toDrillJson } from "../drill-lib";

/** Production's identity (ids, not secrets — the same ones as in fill-golive.ps1). */
export const PRODUCTION = { branch: "br-bitter-frog-aoz82lf7", endpoint: "ep-green-queen-ao8dwj1v" } as const;
/**
 * Development and Test for the restore checks when there is no .env (restore-test.ps1). Ids only; the addresses are
 * not real and are never connected to: resolveDrillPlan just compares their endpoint ids with the target's.
 */
export const KNOWN_TARGETS = {
  SEED_TARGET_BRANCH_ID: "br-morning-scene-aoxm8ctk",
  SEED_TARGET_ENDPOINT_ID: "ep-quiet-river-aoywr8xg",
  DIRECT_URL: "postgresql://ep-quiet-river-aoywr8xg.invalid/none",
  TEST_DATABASE_URL: "postgresql://ep-quiet-brook-aoktw1hh.invalid/none",
  FORBIDDEN_BRANCH_IDS: "br-purple-credit-aooeex9m",
  FORBIDDEN_ENDPOINT_IDS: "ep-quiet-brook-aoktw1hh",
} as const;
const TABLES: readonly string[] = APP_TABLES_IN_FK_ORDER;
const NAME = /^school-(\d{4})(\d{2})(\d{2})-\d{6}\.scbak$/;

export interface BackupPayload {
  takenAt: string;
  migrations: string[];
  checksums: Record<string, string>;
  tables: Record<string, unknown[]>;
}

export interface BackupDeps {
  connect(url: string): Promise<DrillClient>;
  list(): string[];
  write(name: string, data: Buffer): void;
  read(name: string): Buffer;
  rename(from: string, to: string): void;
  remove(name: string): void;
  now(): Date;
  log(line: string): void;
}

/** Keeps the newest 30 days that have a backup, and the first backup of each of the newest 12 months. */
export function backupsToRemove(names: string[]): string[] {
  const ours = names.filter((n) => NAME.test(n)).sort();
  const days = [...new Set(ours.map((n) => n.slice(7, 15)))].slice(-30);
  const firstOfMonth = new Map<string, string>();
  for (const n of ours) if (!firstOfMonth.has(n.slice(7, 13))) firstOfMonth.set(n.slice(7, 13), n);
  const keep = new Set([...firstOfMonth.values()].slice(-12));
  return ours.filter((n) => !days.includes(n.slice(7, 15)) && !keep.has(n));
}

export function openBackup(file: Buffer, passphrase: string): BackupPayload {
  const p = JSON.parse(decryptBackup(file, passphrase).plaintext.toString("utf8")) as BackupPayload;
  if (!p.tables || !p.checksums || !Array.isArray(p.migrations)) throw new DrillError("This file is not a Production backup.");
  return p;
}

const rowCount = (p: BackupPayload) => Object.values(p.tables).reduce((n, r) => n + r.length, 0);

export async function runProductionBackup(url: string, passphrase: string, deps: BackupDeps): Promise<string> {
  if (passphrase.length < MIN_PASSPHRASE) throw new DrillError(`The backup passphrase must be at least ${MIN_PASSPHRASE} characters.`);
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    throw new DrillError("The Production address is missing or not valid.");
  }
  if (u.hostname.split(".")[0] !== PRODUCTION.endpoint || endpointOfUrl(u) !== PRODUCTION.endpoint) throw new DrillError("This is not the Production address. Nothing was read.");
  if (urlRedirectProblems(u, "the address", PRODUCTION.endpoint).length) throw new DrillError("The Production address redirects somewhere else. Nothing was read.");

  const c = await deps.connect(url);
  const payload: BackupPayload = { takenAt: deps.now().toISOString(), migrations: [], checksums: {}, tables: {} };
  try {
    await c.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    assertReadOnly((await c.query<{ transaction_read_only: string }>("SHOW transaction_read_only")).rows[0]?.transaction_read_only);
    const id = (await c.query<DbIdentity>(IDENTITY_SQL)).rows[0];
    if (id?.branch !== PRODUCTION.branch || id.endpoint !== PRODUCTION.endpoint) throw new DrillError("The server is not the Production database. Nothing was saved.");
    const live = (await c.query<{ table_name: string }>("SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' AND table_name <> '_prisma_migrations'")).rows.map((r) => r.table_name);
    // A table this script doesn't know would be missing from the backup without anyone noticing: refuse.
    const unknown = live.filter((t) => !TABLES.includes(t));
    const missing = TABLES.filter((t) => !live.includes(t));
    if (unknown.length || missing.length) throw new DrillError(`The tables don't match scripts/db-tables.ts (${[...unknown, ...missing].join(", ")}). Update the backup script. Nothing was saved.`);
    payload.migrations = (await c.query<{ migration_name: string }>('SELECT migration_name FROM "_prisma_migrations" WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL ORDER BY migration_name')).rows.map((r) => r.migration_name);
    for (const t of TABLES) {
      payload.tables[t] = (await c.query(`SELECT * FROM "${t}"`)).rows;
      assertNoJsDates(t, payload.tables[t]);
      payload.checksums[t] = await checksum(c, t);
      if (payload.checksums[t].split(":")[0] !== String(payload.tables[t].length)) throw new DrillError(`"${t}" was not read completely. Nothing was saved.`);
    }
    await c.query("ROLLBACK");
  } finally {
    await c.end();
  }

  const name = `school-${payload.takenAt.slice(0, 19).replace(/[-:]/g, "").replace("T", "-")}.scbak`;
  const temp = `${name}.partial`;
  const json = Buffer.from(toDrillJson(payload), "utf8");
  deps.write(temp, encryptBackup(json, passphrase, payload.takenAt));
  try {
    if (!decryptBackup(deps.read(temp), passphrase).plaintext.equals(json)) throw new DrillError("The saved file doesn't match what was read.");
  } catch (e) {
    deps.remove(temp);
    throw e;
  }
  deps.rename(temp, name);
  deps.log(`OK: ${name} - ${TABLES.length} tables, ${rowCount(payload)} rows, saved and checked`);
  const files = (payload.tables.stored_file as { deleted_at?: unknown }[]).filter((f) => !f.deleted_at).length;
  if (files) deps.log(`NOTE: ${files} uploaded files (photos, documents) are NOT in this backup`);
  const old = backupsToRemove(deps.list());
  for (const n of old) deps.remove(n);
  if (old.length) deps.log(`Removed ${old.length} old backups`);
  return name;
}

/**
 * Restore into a disposable, migrated and EMPTY database (`.env.restore.local`). The target rules are the drill's:
 * never Production, Development or Test. Compares every table with the checksum taken on Production.
 */
export async function runBackupRestore(file: Buffer, passphrase: string, devEnv: Record<string, string | undefined>, restoreEnv: Record<string, string | undefined>, connect: (url: string) => Promise<DrillClient>, log: (l: string) => void): Promise<void> {
  const plan = resolveDrillPlan({ ...devEnv, FORBIDDEN_BRANCH_IDS: `${devEnv.FORBIDDEN_BRANCH_IDS ?? ""},${PRODUCTION.branch}`, FORBIDDEN_ENDPOINT_IDS: `${devEnv.FORBIDDEN_ENDPOINT_IDS ?? ""},${PRODUCTION.endpoint}` }, restoreEnv);
  const p = openBackup(file, passphrase);
  const c = await connect(plan.targetUrl);
  try {
    const id = (await c.query<DbIdentity>(IDENTITY_SQL)).rows[0];
    if (id?.branch !== plan.target.branchId || id.endpoint !== plan.target.endpointId) throw new DrillError("The server is not the restore database. Nothing was written.");
    for (const t of TABLES) {
      if (!p.tables[t]) throw new DrillError(`The backup has no "${t}" table: use the code version it was made with. Nothing was written.`);
      if (!(await checksum(c, t)).startsWith("0:")) throw new DrillError(`"${t}" is not empty. Nothing was written.`);
    }
    await restoreTables(c, p.tables);
    const wrong: string[] = [];
    for (const t of TABLES) if ((await checksum(c, t)) !== p.checksums[t]) wrong.push(t);
    if (wrong.length) throw new DrillError(`Restored, but these tables differ from Production: ${wrong.join(", ")}`);
    log(`OK: ${TABLES.length} tables, ${rowCount(p)} rows restored and identical to Production at ${p.takenAt}`);
  } finally {
    await c.end();
  }
}
