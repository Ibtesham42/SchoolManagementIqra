import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { parse } from "dotenv";
import pg from "pg";
import { hashPassword } from "../../src/lib/auth/password";
import { assertRunIdentity, E2E_TARGET, E2E_TEST_TARGET, IDENTITY_SQL, resolveRunTarget } from "../../src/lib/db-target-guard";
import { E2E_USERS_WHERE, e2eRateLimitMarkers, FIXTURE_ID_RE, ONLY_E2E_BUCKETS_SQL } from "./e2e-clients";
import { createHrFixture, removeHrFixtures } from "./hr-fixture";
import { createPhase7Fixture, removePhase7Fixtures, restorePhase7Settings, type Phase7Fixture } from "./phase7-fixture";
import { createPortalFixture, enrollFixtureChild, removePortalFixtures, type PortalFixture } from "./portal-fixture";

/**
 * Creates disposable e2e users (one set per browser project) in the development or test database the
 * server under test uses (E2E_DATABASE_URL). Requires the seed to have run (roles exist). Passwords are
 * random per run and written only to playwright/.cache/ (git-ignored).
 *
 * S-06 guard (before any write): E2E_DATABASE_URL (shell) must point at the branch/endpoint allow-listed in
 * E2E_TARGET_BRANCH_ID / E2E_TARGET_ENDPOINT_ID, never at FORBIDDEN_* (production), and the live server must
 * report exactly that identity (read-only check). The accounts are created in ONE transaction that takes the
 * Super Admin guard lock first (ADR-025) and writes an audit row per account; global-teardown removes them.
 */
export const PROJECTS = ["desktop-chrome", "pixel-7", "iphone-14"] as const;
export const E2E_ACTOR_LABEL = "system:e2e-setup";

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

/** Rate-limit bucket markers for this run (needs SESSION_SECRET, the key the server hashes subjects with). */
export function e2eBucketMarkers(env: Record<string, string | undefined>, subjects: string[]): string[] {
  if (!env.SESSION_SECRET) throw new Error("SESSION_SECRET missing in .env — needed to find the e2e rate-limit buckets");
  return e2eRateLimitMarkers(env.SESSION_SECRET, subjects);
}

function e2eUsernames(creds: Record<string, { admin: string; readyAdmin: string; teacher: string; portal?: PortalFixture }>): string[] {
  return Object.values(creds).flatMap((c) => [c.admin, c.readyAdmin, c.teacher, ...(c.portal ? [c.portal.username] : [])]);
}

export default async function globalSetup() {
  const env = e2eEnv();
  if (!env.E2E_DATABASE_URL) {
    console.log("[e2e] E2E_DATABASE_URL not set — database-dependent specs will be skipped (pending).");
    return;
  }
  const client = await connectVerified(env);
  rmSync("ui-audit/findings", { recursive: true, force: true }); // ui-audit.spec: this run's findings only
  for (const f of ["ui-audit-admin.json", "ui-audit-parent.json", "transport-admin.json", "marks-admin.json", "phase7-admin.json", "phase7-checker.json"]) rmSync(`playwright/.cache/${f}`, { force: true }); // stale sessions
  const creds: Record<string, { admin: string; readyAdmin: string; teacher: string; password: string; newPassword: string; portal?: PortalFixture }> = {};
  let phase7: Phase7Fixture | null = null;
  const password = `E2e-${randomBytes(9).toString("base64url")}`;
  const hash = await hashPassword(password); // outside the transaction (Argon2 is slow)
  try {
    await client.query("BEGIN");
    // ADR-025: Super Admin membership changes take the guard lock as the first statement.
    await client.query(`SELECT pg_advisory_xact_lock(hashtext('school_erp.super_admin_guard'))`);
    // Phase 7 closure: settings an interrupted phase7.spec left switched, and its UI-written rows (before the users: RESTRICT FKs).
    if (await restorePhase7Settings(client)) console.log("[e2e] restored school settings left switched by an interrupted phase7.spec run");
    await removePhase7Fixtures(client);
    await client.query(`DELETE FROM "user" WHERE ${E2E_USERS_WHERE}`, [FIXTURE_ID_RE]); // leftovers of an interrupted run only
    await removePortalFixtures(client); // Phase 6A-M4: e2e families left by an interrupted run
    await removeHrFixtures(client); // KI-031 audit: HR / payroll rows left by an interrupted run
    const roles = await client.query<{ id: string; key: string }>(`SELECT id, key FROM role WHERE key IN ('SUPER_ADMIN','TEACHER','PARENT')`);
    const roleId = (k: string) => {
      const r = roles.rows.find((x) => x.key === k);
      if (!r) throw new Error(`Role ${k} missing — run the seed first`);
      return r.id;
    };
    for (const p of PROJECTS) {
      const admin = `e2e-admin-${p}`; // pending forced password change (phase1.spec)
      const readyAdmin = `e2e-ready-admin-${p}`; // no pending change (admin.spec)
      const teacher = `e2e-teacher-${p}`;
      for (const [username, role, mustChange] of [[admin, "SUPER_ADMIN", true], [readyAdmin, "SUPER_ADMIN", false], [teacher, "TEACHER", false]] as const) {
        const id = `e2e${randomBytes(10).toString("hex")}`;
        await client.query(
          `INSERT INTO "user" (id, username, display_name, password_hash, must_change_password, updated_at)
           VALUES ($1, $2, $3, $4, $5, now())`,
          [id, username, role === "SUPER_ADMIN" ? "E2E Admin" : "E2E Teacher", hash, mustChange],
        );
        await client.query(`INSERT INTO user_role (user_id, role_id) VALUES ($1, $2)`, [id, roleId(role)]);
        await client.query(`INSERT INTO audit_log (actor_label, action, entity_type, entity_id, after) VALUES ($1, 'user.create', 'User', $2, $3)`, [
          E2E_ACTOR_LABEL,
          id,
          JSON.stringify({ username, roleKeys: [role], e2e: true }),
        ]);
      }
      // Phase 6A-M4: a synthetic family with a parent account awaiting activation (portal.spec).
      const portal = await createPortalFixture(client, p, roleId("PARENT"));
      creds[p] = { admin, readyAdmin, teacher, password, newPassword: `E2e-new-${randomBytes(9).toString("base64url")}`, portal };
    }
    // KI-031 UI audit (ui-audit.spec): a ready Super Admin, and a synthetic family whose parent is already activated
    // (password = the run's password, consent recorded) so every portal page can be opened without the activation flow.
    {
      const auditAdmin = "e2e-audit-admin";
      const id = `e2e${randomBytes(10).toString("hex")}`;
      await client.query(`INSERT INTO "user" (id, username, display_name, password_hash, must_change_password, updated_at) VALUES ($1, $2, 'E2E Audit Admin', $3, false, now())`, [id, auditAdmin, hash]);
      await client.query(`INSERT INTO user_role (user_id, role_id) VALUES ($1, $2)`, [id, roleId("SUPER_ADMIN")]);
      await client.query(`INSERT INTO audit_log (actor_label, action, entity_type, entity_id, after) VALUES ($1, 'user.create', 'User', $2, $3)`, [E2E_ACTOR_LABEL, id, JSON.stringify({ username: auditAdmin, roleKeys: ["SUPER_ADMIN"], e2e: true })]);
      const family = await createPortalFixture(client, "ui-audit", roleId("PARENT"));
      const { rows } = await client.query<{ id: string }>(
        `UPDATE "user" SET password_hash = $2, privacy_consent_at = now(), privacy_consent_version = 'e2e', updated_at = now() WHERE username = $1 AND id ~ $3 RETURNING id`,
        [family.username, hash, FIXTURE_ID_RE],
      );
      await client.query(`DELETE FROM account_activation WHERE user_id = $1`, [rows[0].id]);
      await enrollFixtureChild(client, family.ownStudentId); // portal notice page: the child must be in a notice audience
      await createHrFixture(client); // KI-031 audit: the HR / payroll detail pages need one employee, salary and run
      // Phase 7 closure journeys (phase7.spec): checker account, library / inventory / TC rows in the same family session.
      phase7 = await createPhase7Fixture(client, { familyStudentId: family.ownStudentId, superAdminRoleId: roleId("SUPER_ADMIN"), passwordHash: hash, actorLabel: E2E_ACTOR_LABEL });
      creds["ui-audit"] = { admin: auditAdmin, readyAdmin: auditAdmin, teacher: auditAdmin, password, newPassword: password, portal: family };
    }
    // Clears lockouts left by earlier e2e runs — only buckets of the e2e client IPs and e2e usernames, never others.
    await client.query(ONLY_E2E_BUCKETS_SQL, [e2eBucketMarkers(env, e2eUsernames(creds))]);
    await client.query("COMMIT");
  } catch (e) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw e;
  } finally {
    await client.end();
  }
  mkdirSync("playwright/.cache", { recursive: true });
  writeFileSync("playwright/.cache/e2e-credentials.json", JSON.stringify({ ...creds, phase7 }), { encoding: "utf8" });
}
