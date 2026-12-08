import { rmSync } from "node:fs";
import { E2E_USERS_WHERE, FIXTURE_ID_RE, ONLY_E2E_BUCKETS_SQL } from "./e2e-clients";
import { connectVerified, E2E_ACTOR_LABEL, e2eBucketMarkers, e2eEnv } from "./global-setup";
import { removeHrFixtures } from "./hr-fixture";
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
  } catch (e) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw e;
  } finally {
    await client.end();
  }
  rmSync("playwright/.cache/e2e-credentials.json", { force: true });
  // ui-audit.spec saved signed-in states (session cookies of the now-deleted e2e accounts).
  for (const f of ["ui-audit-admin.json", "ui-audit-parent.json"]) rmSync(`playwright/.cache/${f}`, { force: true });
}
