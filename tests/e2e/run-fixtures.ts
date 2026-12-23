import { randomBytes } from "node:crypto";
import { createAuditRecords } from "./audit-records-fixture";
import { createHrFixture } from "./hr-fixture";
import { createPhase7Fixture, type Phase7Fixture } from "./phase7-fixture";
import { createPortalFixture, enrollFixtureChild, type PortalFixture } from "./portal-fixture";
import type { Db } from "./run-cleanup";
import type { LedgerBuilder } from "./run-ledger";

export const PROJECTS = ["desktop-chrome", "pixel-7", "iphone-14"] as const;
export const E2E_ACTOR_LABEL = "system:e2e-setup";

export type ProjectCreds = { admin: string; readyAdmin: string; teacher: string; password: string; newPassword: string; portal?: PortalFixture };
export type RunCreds = Record<string, ProjectCreds> & { phase7?: Phase7Fixture };

/**
 * The run's disposable accounts and fixtures (global-setup calls this inside its guarded transaction, after the Super
 * Admin guard lock). Every id comes from the ledger builder (run-scoped, recorded); usernames carry the run id, so a
 * preserved account of an earlier run can never collide with this run's. Nothing is deleted here.
 */
export async function createRunFixtures(db: Db, ledger: LedgerBuilder, opts: { password: string; passwordHash: string }): Promise<RunCreds> {
  const { rows: roles } = await db.query<{ id: string; key: string }>(`SELECT id, key FROM role WHERE key IN ('SUPER_ADMIN','TEACHER','PARENT')`);
  const roleId = (k: string) => {
    const r = roles.find((x) => x.key === k);
    if (!r) throw new Error(`Role ${k} missing — run the seed first`);
    return r.id;
  };
  const account = async (username: string, role: string, displayName: string, mustChange: boolean) => {
    const id = ledger.accountId();
    await db.query(`INSERT INTO "user" (id, username, display_name, password_hash, must_change_password, updated_at) VALUES ($1, $2, $3, $4, $5, now())`, [id, username, displayName, opts.passwordHash, mustChange]);
    await db.query(`INSERT INTO user_role (user_id, role_id) VALUES ($1, $2)`, [id, roleId(role)]);
    await db.query(`INSERT INTO audit_log (actor_label, action, entity_type, entity_id, after) VALUES ($1, 'user.create', 'User', $2, $3)`, [E2E_ACTOR_LABEL, id, JSON.stringify({ username, roleKeys: [role], e2e: true, run: ledger.runId })]);
    return id;
  };
  const creds: RunCreds = {};
  for (const p of PROJECTS) {
    const admin = ledger.username(`admin-${p}`); // pending forced password change (phase1.spec)
    const readyAdmin = ledger.username(`ready-admin-${p}`); // no pending change (admin.spec)
    const teacher = ledger.username(`teacher-${p}`);
    await account(admin, "SUPER_ADMIN", "E2E Admin", true);
    await account(readyAdmin, "SUPER_ADMIN", "E2E Admin", false);
    await account(teacher, "TEACHER", "E2E Teacher", false);
    // Phase 6A-M4: a synthetic family with a parent account awaiting activation (portal.spec).
    const portal = await createPortalFixture(db, ledger, p, roleId("PARENT"));
    creds[p] = { admin, readyAdmin, teacher, password: opts.password, newPassword: `E2e-new-${randomBytes(9).toString("base64url")}`, portal };
  }
  // KI-031 UI audit (ui-audit.spec): a ready Super Admin, and a synthetic family whose parent is already activated, so
  // every portal page can be opened without the activation flow; HR / payroll rows; the Phase 7 journeys' fixture.
  const auditAdmin = ledger.username("audit-admin");
  const auditAdminId = await account(auditAdmin, "SUPER_ADMIN", "E2E Audit Admin", false);
  const family = await createPortalFixture(db, ledger, "ui-audit", roleId("PARENT"), { passwordHash: opts.passwordHash });
  const child = await enrollFixtureChild(db, ledger, { studentId: family.ownStudentId, sessionId: family.sessionId });
  await createHrFixture(db, ledger);
  await createAuditRecords(db, ledger, { child, studentId: family.ownStudentId, createdById: auditAdminId });
  creds.phase7 = await createPhase7Fixture(db, ledger, { child, superAdminRoleId: roleId("SUPER_ADMIN"), passwordHash: opts.passwordHash, actorLabel: E2E_ACTOR_LABEL });
  creds["ui-audit"] = { admin: auditAdmin, readyAdmin: auditAdmin, teacher: auditAdmin, password: opts.password, newPassword: opts.password, portal: family };
  return creds;
}
