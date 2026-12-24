/**
 * Production backup (docs/BACKUP_AND_RECOVERY.md). Started by scripts/production/backup.ps1, which passes the address
 * and the passphrase to this one process only; neither is ever printed or saved here.
 *
 *   run --dest <folder>       back up now
 *   check --from <file>       open a backup and show what is in it (counts only)
 *   restore --from <file>     into the empty database of .env.restore.local, or the one restore-test.ps1 passes in
 *                             SCHOOLERP_RESTORE_URL/_BRANCH/_ENDPOINT (owner approval)
 */
import { existsSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { parse } from "dotenv";
import pg from "pg";
import { assertShellClean } from "../src/lib/db-target-guard";
import type { DrillClient } from "./backup-drill-core";
import { drillSessionOptions, isWithin, textDateTimeTypes } from "./drill-lib";
import { KNOWN_TARGETS, openBackup, runBackupRestore, runProductionBackup } from "./production/backup-core";

const sanitize = (m: string) => m.replace(/postgres(ql)?:\/\/[^\s]+/g, "<url>").replace(/npg_[A-Za-z0-9]+/g, "***");
const connect = (readOnly: boolean) => async (url: string) => {
  const c = new pg.Client({ connectionString: url, connectionTimeoutMillis: 30_000, options: drillSessionOptions(readOnly), types: textDateTimeTypes(pg.types) });
  await c.connect();
  return c as unknown as DrillClient;
};
const envFile = (n: string) => parse(readFileSync(resolve(n)));

/** Same checks either way (resolveDrillPlan + live identity): never Production, Development or Test. */
function restoreTarget(): Record<string, string | undefined> {
  const e = process.env;
  return e.SCHOOLERP_RESTORE_URL ? { DIRECT_URL: e.SCHOOLERP_RESTORE_URL, DRILL_TARGET_BRANCH_ID: e.SCHOOLERP_RESTORE_BRANCH, DRILL_TARGET_ENDPOINT_ID: e.SCHOOLERP_RESTORE_ENDPOINT } : envFile(".env.restore.local");
}

async function main([command, flag, path]: string[]) {
  assertShellClean(process.env);
  const passphrase = process.env.SCHOOLERP_BACKUP_PASSPHRASE ?? "";
  if (!path || !isAbsolute(path) || flag !== (command === "run" ? "--dest" : "--from")) throw new Error("Use: run --dest <folder> | check --from <file> | restore --from <file> (full paths)");
  if (!existsSync(path)) throw new Error("The folder or file was not found.");
  if (command === "run") {
    if (isWithin(process.cwd(), path)) throw new Error("Choose a folder outside the project.");
    await runProductionBackup(process.env.SCHOOLERP_BACKUP_URL ?? "", passphrase, {
      connect: connect(true),
      list: () => readdirSync(path),
      write: (n, d) => writeFileSync(join(path, n), d, { flag: "wx" }),
      read: (n) => readFileSync(join(path, n)),
      rename: (a, b) => renameSync(join(path, a), join(path, b)),
      remove: (n) => rmSync(join(path, n)),
      now: () => new Date(),
      log: (l) => console.log(l),
    });
  } else if (command === "check") {
    const p = openBackup(readFileSync(path), passphrase);
    console.log(`OK: opens. Taken ${p.takenAt}, ${p.migrations.length} migrations, ${Object.keys(p.tables).length} tables`);
    for (const [t, rows] of Object.entries(p.tables)) if (rows.length) console.log(`  ${t}: ${rows.length}`);
  } else if (command === "restore") {
    await runBackupRestore(readFileSync(path), passphrase, process.env.SCHOOLERP_RESTORE_URL ? KNOWN_TARGETS : envFile(".env"), restoreTarget(), connect(false), (l) => console.log(l));
  } else throw new Error("Unknown command.");
}

main(process.argv.slice(2)).catch((e: unknown) => {
  console.log(`FAILED: ${sanitize(e instanceof Error ? e.message : String(e))}`); // stdout: backup.ps1 keeps it in the log
  process.exitCode = 1;
});
