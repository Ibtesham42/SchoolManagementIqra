import { rmSync } from "node:fs";
import { connectVerified, e2eEnv } from "./global-setup";
import { SAVED_SESSIONS } from "./launcher-env";
import { restorePhase7Settings } from "./phase7-fixture";
import { cleanupRun, countOtherRunsLeftovers, countRunLeftovers } from "./run-cleanup";
import { E2E_ACTOR_LABEL } from "./run-fixtures";
import { readLedgerFile, removeLedger } from "./run-ledger";

/**
 * S-06 + owner rule (2026-12-16, after KI-125): removes exactly the rows THIS run created — the ids in its run ledger and
 * the rows that hang off them or were created by its accounts (run-cleanup.ts) — in ONE transaction with the Super
 * Admin guard lock first, rolled back on any ownership doubt or count difference. Nothing of earlier runs, real users,
 * staff, families or students is eligible; audit_log is never deleted or changed (one summary row is appended).
 * The ledger is removed only after a successful cleanup (kept for review otherwise). Local credentials and saved
 * sessions are removed on every exit path. Without E2E_DATABASE_URL nothing was created, so nothing is done.
 */
export default async function globalTeardown() {
  const env = e2eEnv();
  try {
    if (!env.E2E_DATABASE_URL) return;
    const read = readLedgerFile();
    if (!read) {
      console.log("[e2e] no run ledger (setup did not commit) — nothing to remove");
      return;
    }
    if ("error" in read) throw new Error(`[e2e] run ledger refused (${read.error}) — nothing removed; the file is kept for review`);
    const { ledger } = read;
    const client = await connectVerified(env);
    try {
      let settingsError: unknown = null;
      // Settings phase7.spec switched, if its afterAll did not run (compare-and-set update; own transaction).
      try {
        await client.query("BEGIN");
        if (await restorePhase7Settings(client)) console.log("[e2e] restored school settings left switched by phase7.spec");
        await client.query("COMMIT");
      } catch (e) {
        await client.query("ROLLBACK").catch(() => undefined);
        settingsError = e;
        console.error("[e2e] phase 7 settings not restored:", e instanceof Error ? e.message : "unknown");
      }
      const removed = await cleanupRun(client, ledger, { sessionSecret: env.SESSION_SECRET, actorLabel: E2E_ACTOR_LABEL });
      console.log(`[e2e] run ${ledger.runId}: removed by exact id ${JSON.stringify(removed)}`);
      // Prove it (read only): nothing of this run is left. Earlier runs' rows are reported, never removed.
      const left = await countRunLeftovers(client, ledger);
      const other = await countOtherRunsLeftovers(client, ledger);
      if (other.accounts || other.sessions) console.log(`[e2e] preserved rows of earlier e2e runs (not touched): ${JSON.stringify(other)}`);
      const total = Object.values(left).reduce((a, n) => a + n, 0);
      if (total > 0) throw new Error(`[e2e] run ${ledger.runId} cleanup left ${total} row(s): ${JSON.stringify(left)} — ledger kept for review`);
      removeLedger();
      if (settingsError) throw settingsError; // KI-140: the rows are gone, but switched school settings must fail the run
    } finally {
      await client.end();
    }
  } finally {
    removeLocalSecrets();
  }
}

/** M6 review L-2: local credentials and saved sessions are removed on every exit path (also when the cleanup throws). */
function removeLocalSecrets(): void {
  for (const f of ["e2e-credentials.json", ...SAVED_SESSIONS]) {
    try {
      rmSync(`playwright/.cache/${f}`, { force: true });
    } catch {
      console.error(`[e2e] could not remove playwright/.cache/${f} — delete it by hand`); // review I-N1: never mask the run's own error
    }
  }
}
