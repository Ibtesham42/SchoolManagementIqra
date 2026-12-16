import { rmSync } from "node:fs";
import { E2E_USERS_WHERE, FIXTURE_ID_RE, ONLY_E2E_BUCKETS_SQL } from "./e2e-clients";
import { connectVerified, E2E_ACTOR_LABEL, e2eBucketMarkers, e2eEnv } from "./global-setup";
import { removeHrFixtures } from "./hr-fixture";
import { PHASE7_LEFTOVER_SQL, removePhase7Fixtures, restorePhase7Settings } from "./phase7-fixture";
import { removePortalFixtures } from "./portal-fixture";

/**
 * S-06: removes the disposable e2e accounts (and the rate-limit buckets of the e2e clients) after the run (same target guard as the setup; one transaction
 * with the Super Admin guard lock first; audited). Their login sessions cascade. The credentials file is
 * deleted. Without E2E_DATABASE_URL nothing was created, so nothing is done.
 */
export default async function globalTeardown() {
  const env = e2eEnv();
  if (!env.E2E_DATABASE_URL) return;
  const client = await connectVerified(env);
  try {
    // Phase 7 closure: settings phase7.spec switched (if its afterAll did not run) and the rows its journeys wrote. Own
    // transaction, BEFORE the accounts go (student_import_window → "user" is RESTRICT).
    try {
      await client.query("BEGIN");
      if (await restorePhase7Settings(client)) console.log("[e2e] restored school settings left switched by phase7.spec");
      await removePhase7Fixtures(client);
      await client.query("COMMIT");
    } catch (e) {
      await client.query("ROLLBACK").catch(() => undefined);
      console.error("[e2e] phase 7 fixtures not removed:", e instanceof Error ? e.message : "unknown");
    }
    await client.query("BEGIN");
    await client.query(`SELECT pg_advisory_xact_lock(hashtext('school_erp.super_admin_guard'))`);
    const { rows } = await client.query<{ id: string; username: string }>(`DELETE FROM "user" WHERE ${E2E_USERS_WHERE} RETURNING id, username`, [FIXTURE_ID_RE]);
    // Rate-limit buckets this run created (e2e client IPs, e2e usernames and user ids) — nothing else.
    await client.query(ONLY_E2E_BUCKETS_SQL, [e2eBucketMarkers(env, rows.flatMap((r) => [r.id, r.username]))]);
    await client.query(`INSERT INTO audit_log (actor_label, action, entity_type, after) VALUES ($1, 'user.delete', 'User', $2)`, [E2E_ACTOR_LABEL, JSON.stringify({ e2eAccountsRemoved: rows.length })]);
    await client.query("COMMIT");
    // Review 6A-M4 L2: the e2e families go in a SEPARATE transaction after the accounts are gone — a failure here
    // (e.g. someone linked a real account to an e2e guardian) never brings the e2e Super Admin accounts back.
    try {
      await client.query("BEGIN");
      await removePortalFixtures(client);
      await removeHrFixtures(client); // KI-031 audit (fixture ids only)
      await client.query("COMMIT");
    } catch (e) {
      await client.query("ROLLBACK").catch(() => undefined);
      console.error("[e2e] portal fixtures not removed:", e instanceof Error ? e.message : "unknown");
    }
    // 7A-M6: prove the cleanup — count every kind of synthetic row the e2e fixtures create (read only). Any leftover fails the run.
    const leftovers = await countFixtureLeftovers(client);
    const total = Object.values(leftovers).reduce((a, n) => a + n, 0);
    console.log(`[e2e] fixture cleanup check: ${total} leftover synthetic row(s)${total ? ` — ${JSON.stringify(leftovers)}` : ""}`);
    if (total > 0) throw new Error(`e2e fixture cleanup left ${total} synthetic row(s) on the Test branch: ${JSON.stringify(leftovers)}`);
  } catch (e) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw e;
  } finally {
    removeLocalSecrets();
    await client.end();
  }
}

/** M6 review L-2: local credentials and saved sessions are removed on every exit path (also when the leftover check throws). */
function removeLocalSecrets(): void {
  // transport.spec and ui-audit.spec signed-in states (session cookies of the now-deleted e2e accounts).
  for (const f of ["e2e-credentials.json", "transport-admin.json", "marks-admin.json", "ui-audit-admin.json", "ui-audit-parent.json", "phase7-admin.json", "phase7-checker.json"]) {
    try {
      rmSync(`playwright/.cache/${f}`, { force: true });
    } catch {
      console.error(`[e2e] could not remove playwright/.cache/${f} — delete it by hand`); // review I-N1: never mask the run's own error
    }
  }
}

/** Synthetic e2e rows still present (fixture ids / "E2E" names / rows tied to E2E sessions). Read only. */
async function countFixtureLeftovers(client: Awaited<ReturnType<typeof connectVerified>>): Promise<Record<string, number>> {
  const e2eSessions = `SELECT id FROM academic_session WHERE name LIKE 'E2E-%' AND id ~ $1`;
  const q: Record<string, string> = {
    users: `SELECT count(*)::int AS n FROM "user" WHERE ${E2E_USERS_WHERE}`,
    sessions: `SELECT count(*)::int AS n FROM (${e2eSessions}) s`,
    students: `SELECT count(*)::int AS n FROM student WHERE id ~ $1`,
    enrollments: `SELECT count(*)::int AS n FROM student_enrollment WHERE academic_session_id IN (${e2eSessions})`,
    transportAllocations: `SELECT count(*)::int AS n FROM student_transport WHERE academic_session_id IN (${e2eSessions})`,
    feeCharges: `SELECT count(*)::int AS n FROM student_fee_charge WHERE academic_session_id IN (${e2eSessions})`,
    feeInstallments: `SELECT count(*)::int AS n FROM fee_installment WHERE id ~ $1 AND name LIKE 'E2E Audit Installment %'`,
    routes: `SELECT count(*)::int AS n FROM transport_route WHERE id ~ $1 AND name LIKE 'E2E Audit Route %'`,
    stops: `SELECT count(*)::int AS n FROM transport_stop WHERE id ~ $1`,
    fareSlabs: `SELECT count(*)::int AS n FROM transport_fare_slab WHERE id ~ $1 AND name LIKE 'E2E Audit Zone %'`,
    vehicles: `SELECT count(*)::int AS n FROM transport_vehicle WHERE id ~ $1 AND label LIKE 'E2E Audit Bus %'`,
    crew: `SELECT count(*)::int AS n FROM transport_crew WHERE id ~ $1 AND external_name LIKE 'E2E Audit Attendant %'`,
    classes: `SELECT count(*)::int AS n FROM school_class WHERE id ~ $1 AND name LIKE 'E2E Audit Class %'`,
    marksSheets: `SELECT count(*)::int AS n FROM marks_sheet WHERE academic_session_id IN (${e2eSessions})`,
    examMarks: `SELECT count(*)::int AS n FROM examination_marks WHERE academic_session_id IN (${e2eSessions})`,
    ...PHASE7_LEFTOVER_SQL,
  };
  const out: Record<string, number> = {};
  for (const [k, sql] of Object.entries(q)) {
    const params = sql.includes("$1") ? [FIXTURE_ID_RE] : [];
    out[k] = (await client.query<{ n: number }>(sql, params)).rows[0]!.n;
  }
  return out;
}
