import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { parse } from "dotenv";
import pg from "pg";
import { hashPassword } from "../../src/lib/auth/password";
import { assertRunIdentity, E2E_TARGET, E2E_TEST_TARGET, IDENTITY_SQL, resolveRunTarget } from "../../src/lib/db-target-guard";
import { restorePhase7Settings } from "./phase7-fixture";
import { countOtherRunsLeftovers } from "./run-cleanup";
import { createRunFixtures, E2E_ACTOR_LABEL, PROJECTS } from "./run-fixtures";
import { LEDGER_FILE, LedgerBuilder, readLedgerFile, removeLedger, writeLedger } from "./run-ledger";

/**
 * Creates this run's disposable e2e accounts and fixtures in the development or test database the server under test
 * uses (E2E_DATABASE_URL). Requires the seed to have run (roles exist). Passwords are random per run and written only
 * to playwright/.cache/ (git-ignored).
 *
 * S-06 guard (before any write): E2E_DATABASE_URL (shell) must point at the branch/endpoint allow-listed in
 * E2E_TARGET_BRANCH_ID / E2E_TARGET_ENDPOINT_ID, never at FORBIDDEN_* (production), and the live server must report
 * exactly that identity (read-only check). Everything is created in ONE transaction that takes the Super Admin guard
 * lock first (ADR-025) and writes an audit row per account.
 *
 * Owner rule (2026-12-16, after KI-125): setup deletes NOTHING in the database. Every id it creates is run-scoped and
 * recorded in the run ledger (run-ledger.ts), written before COMMIT; global-teardown removes exactly those rows. An
 * earlier run's leftovers are preserved and only counted (read only); its ledger, if still present, is kept aside.
 */
export { E2E_ACTOR_LABEL, PROJECTS };

/** Allow-list and forbidden ids come from .env; E2E_DATABASE_URL (and any override) from the shell. */
export function e2eEnv(): Record<string, string | undefined> {
  const fromFile = existsSync(".env") ? parse(readFileSync(".env")) : {};
  return { ...fromFile, ...process.env };
}

/** Guard + connect; throws (nothing written) unless the target is the allow-listed branch/endpoint. */
export async function connectVerified(env: Record<string, string | undefined>): Promise<pg.Client> {
  // `npm run test:e2e:test` sets E2E_TEST_BRANCH_ONLY=1: then only the Test branch (TEST_TARGET_*) is accepted and
  // development / production are refused here too, not only in the launcher.
  const spec = env.E2E_TEST_BRANCH_ONLY === "1" ? E2E_TEST_TARGET : E2E_TARGET;
  const target = resolveRunTarget(env, spec);
  const client = new pg.Client({ connectionString: env.E2E_DATABASE_URL });
  await client.connect();
  try {
    await client.query("BEGIN READ ONLY");
    const { rows } = await client.query<{ branch: string | null; endpoint: string | null }>(IDENTITY_SQL);
    assertRunIdentity(rows[0], target, spec);
    await client.query("ROLLBACK");
    return client;
  } catch (e) {
    await client.end().catch(() => undefined);
    throw e;
  }
}

export default async function globalSetup() {
  const env = e2eEnv();
  if (!env.E2E_DATABASE_URL) {
    console.log("[e2e] E2E_DATABASE_URL not set — database-dependent specs will be skipped (pending).");
    return;
  }
  // A ledger left by an interrupted run is never acted on automatically: it is moved aside for the owner to review.
  const stale = readLedgerFile();
  if (stale) {
    const aside = `${LEDGER_FILE.replace(/\.json$/, "")}-${Date.now()}.unreviewed.json`;
    writeFileSync(aside, readFileSync(LEDGER_FILE));
    removeLedger();
    console.warn(`[e2e] an earlier run's ledger was found (its rows were NOT removed) — kept as ${aside} for review`);
  }
  const client = await connectVerified(env);
  rmSync("ui-audit/findings", { recursive: true, force: true }); // ui-audit.spec: this run's findings only
  for (const f of ["ui-audit-admin.json", "ui-audit-parent.json", "transport-admin.json", "marks-admin.json", "phase7-admin.json", "phase7-checker.json", "website-admin.json"]) rmSync(`playwright/.cache/${f}`, { force: true }); // stale sessions
  const password = `E2e-${randomBytes(9).toString("base64url")}`;
  const hash = await hashPassword(password); // outside the transaction (Argon2 is slow)
  const ledger = new LedgerBuilder();
  let creds;
  try {
    await client.query("BEGIN");
    // ADR-025: Super Admin membership changes take the guard lock as the first statement.
    await client.query(`SELECT pg_advisory_xact_lock(hashtext('school_erp.super_admin_guard'))`);
    // Settings an interrupted phase7.spec left switched: compare-and-set restore (an update, never a delete).
    if (await restorePhase7Settings(client)) console.log("[e2e] restored school settings left switched by an interrupted phase7.spec run");
    creds = await createRunFixtures(client, ledger, { password, passwordHash: hash });
    const other = await countOtherRunsLeftovers(client, ledger.toJSON());
    if (other.accounts || other.sessions) console.log(`[e2e] preserved rows of earlier e2e runs (not touched): ${JSON.stringify(other)}`);
    writeLedger(ledger.toJSON()); // before COMMIT: a committed run always has its ledger
    await client.query("COMMIT");
  } catch (e) {
    await client.query("ROLLBACK").catch(() => undefined);
    removeLedger(); // nothing was committed
    throw e;
  } finally {
    await client.end();
  }
  console.log(`[e2e] run ${ledger.runId}: ${ledger.toJSON().accounts.length} accounts and ${Object.values(ledger.toJSON().rows).flat().length} fixture rows recorded in the run ledger`);
  mkdirSync("playwright/.cache", { recursive: true });
  writeFileSync("playwright/.cache/e2e-credentials.json", JSON.stringify(creds), { encoding: "utf8" });
}
