import { createHash, randomBytes } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { cleanupRun, CleanupStopped, countRunLeftovers, executeRunCleanup, planRunCleanup, type Db } from "../e2e/run-cleanup";
import { createRunFixtures } from "../e2e/run-fixtures";
import { auditUrl, discover, ERP_IDS, PORTAL_IDS, type AuditRecord } from "../e2e/ui-audit-routes";
import { isRunId, LedgerBuilder, validateLedger, type RunLedger } from "../e2e/run-ledger";

/**
 * Owner rule (2026-12-16, after KI-125): the shared e2e teardown removes only the current run's rows, by exact id.
 * Proven OFFLINE: the real setup fixtures (createRunFixtures) and the real teardown (cleanupRun) run against an
 * in-memory Postgres (PGlite) with every migration applied — including the append-only audit_log trigger. No network,
 * no Test / Production database.
 */
const ROOT = join(__dirname, "..", "..");
let pg: PGlite;
let db: Db;
const SECRET = "unit-test-secret-0123456789abcdef";
const hash = "$argon2id$v=19$m=19456,t=2,p=1$c3ludGhldGlj$c3ludGhldGljc3ludGhldGljc3ludGhldGlj"; // never verified here

const cuid = () => `c${randomBytes(12).toString("hex").slice(0, 23)}`; // 24 chars, like the app's ids
const one = async <T,>(sql: string, params: unknown[] = []) => (await db.query<T & Record<string, unknown>>(sql, params)).rows[0] as T;
const n = async (sql: string, params: unknown[] = []) => (await one<{ n: number }>(sql, params)).n;
const ledgerIds = (l: RunLedger) => [...l.accounts, ...Object.values(l.rows).flat()];
/** How many of a ledger's rows still exist, per table (accounts in "user"). */
async function present(l: RunLedger): Promise<number> {
  let total = await n(`SELECT count(*)::int AS n FROM "user" WHERE id = ANY($1)`, [l.accounts]);
  for (const [table, ids] of Object.entries(l.rows)) total += await n(`SELECT count(*)::int AS n FROM "${table}" WHERE id = ANY($1)`, [ids]);
  return total;
}
const auditDigest = async () => one<{ n: number; h: string }>(`SELECT count(*)::int AS n, md5(coalesce(string_agg(a::text, '|' ORDER BY a.id), '')) AS h FROM audit_log a`);
async function newRun(): Promise<{ ledger: RunLedger; creds: Awaited<ReturnType<typeof createRunFixtures>> }> {
  const b = new LedgerBuilder();
  await db.query("BEGIN");
  const creds = await createRunFixtures(db, b, { password: "x", passwordHash: hash });
  await db.query("COMMIT");
  return { ledger: b.toJSON(), creds };
}
const accountId = async (username: string) => (await one<{ id: string }>(`SELECT id FROM "user" WHERE username = $1`, [username])).id;

beforeAll(async () => {
  let vector: unknown;
  try {
    ({ vector } = await import("@electric-sql/pglite/vector"));
  } catch {
    /* not needed if no migration uses it */
  }
  pg = new PGlite(vector ? { extensions: { vector: vector as never } } : {});
  const dirs = readdirSync(join(ROOT, "prisma", "migrations")).filter((d) => existsSync(join(ROOT, "prisma", "migrations", d, "migration.sql"))).sort();
  for (const d of dirs) await pg.exec(readFileSync(join(ROOT, "prisma", "migrations", d, "migration.sql"), "utf8"));
  db = {
    query: (async (sql: string, params?: unknown[]) => {
      const r = await pg.query(sql, params);
      return { rows: r.rows, rowCount: /^\s*(DELETE|UPDATE|INSERT)/i.test(sql) ? (r.affectedRows ?? 0) : r.rows.length };
    }) as unknown as Db["query"],
  };
  for (const key of ["SUPER_ADMIN", "TEACHER", "PARENT", "PRINCIPAL", "SCHOOL_ADMIN"]) await db.query(`INSERT INTO role (id, key, name, is_system, updated_at) VALUES ($1, $2, $2, true, now())`, [cuid(), key]);
}, 120_000);

afterAll(async () => {
  await pg?.close();
});

describe("run ledger", () => {
  it("ids carry the run id; a ledger with any foreign id is refused", () => {
    const b = new LedgerBuilder("1a2b3c4d");
    const id = b.id("student");
    expect(id).toMatch(/^e2e1a2b3c4d[0-9a-f]{12}$/);
    expect(new RegExp("^e2e[0-9a-f]{20}$").test(id)).toBe(true); // still a fixture id (23 chars)
    expect(isRunId(id, "1a2b3c4d")).toBe(true);
    expect(isRunId(id, "99999999")).toBe(false);
    expect(isRunId(`e2e${"ab12".repeat(5)}`, "1a2b3c4d")).toBe(false); // pre-ledger fixture id
    expect(isRunId("ck0ah1u51i8r2f1w34djxcng", "1a2b3c4d")).toBe(false); // an app id
    expect(b.username("admin-pixel-7")).toBe("e2e-1a2b3c4d-admin-pixel-7");
    const good = b.toJSON();
    expect(validateLedger(good)).toEqual({ ledger: good });
    expect(validateLedger({ ...good, rows: { student: [id, new LedgerBuilder("99999999").id("student")] } })).toHaveProperty("error");
    expect(validateLedger({ ...good, accounts: ["ck0ah1u51i8r2f1w34djxcng"] })).toHaveProperty("error");
    expect(validateLedger({ ...good, rows: { 'user"; drop': [id] } })).toHaveProperty("error");
    expect(validateLedger({ ...good, runId: "../../x" })).toHaveProperty("error");
    expect(validateLedger(null)).toHaveProperty("error");
  });
});

describe("e2e teardown against a real schema (PGlite, every migration)", () => {
  let prev: RunLedger;
  let cur: Awaited<ReturnType<typeof newRun>>;
  const real: Record<string, string> = {};

  beforeAll(async () => {
    // Real school data and the KI-125 rows (retained by owner decision) that must never be touched.
    real.user = cuid();
    await db.query(`INSERT INTO "user" (id, username, display_name, password_hash, updated_at) VALUES ($1, 'principal', 'Real Principal', $2, now())`, [real.user, hash]);
    real.session = cuid();
    await db.query(`INSERT INTO academic_session (id, name, start_date, end_date, status, updated_at) VALUES ($1, '2026-27', DATE '2026-04-01', DATE '2027-03-31', 'ACTIVE', now())`, [real.session]);
    real.student = cuid();
    await db.query(
      `INSERT INTO student (id, student_code, admission_no, first_name, full_name, full_name_normalized, dob, gender, admission_date, admitted_session_id, updated_at) VALUES ($1, 'S-1', 'A-1', 'Real', 'Real Pupil', 'real pupil', DATE '2015-01-01', 'MALE', DATE '2026-04-01', $2, now())`,
      [real.student, real.session],
    );
    for (const r of ["school_admin", "principal"]) await db.query(`INSERT INTO "user" (id, username, display_name, password_hash, updated_at) VALUES ($1, $2, 'Synthetic', 'x', now())`, [cuid(), `cmspmxq1x8et-${r}`]);
    real.ki125Page = cuid();
    await db.query(`INSERT INTO cms_page (id, slug, title, updated_at) VALUES ($1, 'cmspmxq1x8et-page', 'Synthetic page', now())`, [real.ki125Page]);
    // A pre-ledger e2e account (old naming, old fixture id) — an earlier run's leftover: preserved.
    real.oldE2e = `e2e${randomBytes(10).toString("hex")}`;
    await db.query(`INSERT INTO "user" (id, username, display_name, password_hash, updated_at) VALUES ($1, 'e2e-admin-desktop-chrome', 'E2E Admin', $2, now())`, [real.oldE2e, hash]);
    await db.query(`INSERT INTO audit_log (actor_label, action, entity_type, entity_id) VALUES ('system:e2e-setup', 'user.create', 'User', $1)`, [real.oldE2e]);

    prev = (await newRun()).ledger; // an earlier, interrupted run: never cleaned by this run
    cur = await newRun(); // this run — created next to the earlier run's leftovers (no username / payroll month clash)

    // Rows the current run's journeys write through the UI (ordinary ids, provenance = this run's accounts / fixtures).
    const admin = await accountId(cur.creds["desktop-chrome"]!.readyAdmin);
    const audit = await accountId(cur.creds["ui-audit"]!.admin);
    real.uiUser = cuid();
    await db.query(`INSERT INTO "user" (id, username, display_name, password_hash, updated_at) VALUES ($1, 'e2e-new-desktop-chrome-x1', 'E2E New Teacher', $2, now())`, [real.uiUser, hash]);
    await db.query(`INSERT INTO audit_log (actor_id, action, entity_type, entity_id) VALUES ($1, 'user.create', 'User', $2)`, [admin, real.uiUser]);
    real.uiRole = cuid();
    await db.query(`INSERT INTO role (id, key, name, updated_at) VALUES ($1, 'E2E_DESKTOP_X1', 'E2E Coordinator', now())`, [real.uiRole]);
    await db.query(`INSERT INTO audit_log (actor_id, action, entity_type, entity_id) VALUES ($1, 'role.create', 'Role', $2)`, [admin, real.uiRole]);
    real.file = cuid();
    await db.query(`INSERT INTO stored_file (id, visibility, provider, storage_key, original_name, mime_type, size_bytes, sha256, uploaded_by_id, purpose) VALUES ($1, 'PUBLIC', 'memory', $2, 'p.pdf', 'application/pdf', 10, $3, $4, 'cms.download')`, [real.file, `public/${real.file}`, "a".repeat(64), audit]);
    await db.query(`INSERT INTO cms_download (id, title, file_id, created_by_id, updated_at) VALUES ($1, 'E2E prospectus', $2, $3, now())`, [cuid(), real.file, audit]);
    await db.query(`INSERT INTO cms_post (id, kind, slug, title, created_by_id, updated_at) VALUES ($1, 'NOTICE', 'e2e-notice', 'E2E notice', $2, now())`, [cuid(), audit]);
    await db.query(`INSERT INTO student_import_window (id, opened_by_id, reason, expires_at, updated_at) VALUES ($1, $2, 'E2E import journey', now() + interval '20 minutes', now())`, [cuid(), audit]);
    await db.query(`INSERT INTO rate_limit_bucket (key, count, expires_at) VALUES ($1, 3, now() + interval '1 hour')`, [`login:${createHash("sha256").update("unrelated").digest("hex").slice(0, 32)}:1`]);
    // The earlier run's UI rows: never eligible.
    const prevAudit = prev.accounts[prev.accounts.length - 2]!;
    await db.query(`INSERT INTO cms_post (id, kind, slug, title, created_by_id, updated_at) VALUES ($1, 'NEWS', 'old-e2e-news', 'Old', $2, now())`, [cuid(), prevAudit]);
  }, 120_000);

  it("removes every row of the current run and nothing else; audit_log only gains the summary row", async () => {
    const before = await auditDigest();
    const prevBefore = await present(prev);
    expect(await present(cur.ledger)).toBe(ledgerIds(cur.ledger).length);
    const removed = await cleanupRun(db, cur.ledger, { sessionSecret: SECRET, actorLabel: "system:e2e-setup" });

    expect(removed.user).toBe(cur.ledger.accounts.length + 1); // + the UI-created user
    expect(removed.role).toBe(1);
    expect(removed.cms_post).toBe(cur.ledger.rows.cms_post!.length + 1); // the audit fixture's + the journey's
    expect(removed.cms_download).toBe(cur.ledger.rows.cms_download!.length + 1); // the audit fixture's + the journey's
    expect(removed.stored_file).toBe(cur.ledger.rows.stored_file!.length + 1); // the audit fixture's + the journey's
    expect(removed.student_import_window).toBe(1);
    expect(await present(cur.ledger)).toBe(0);
    expect(Object.values(await countRunLeftovers(db, cur.ledger)).reduce((a, b) => a + b, 0)).toBe(0);

    // Preserved: the earlier run (fully), its UI row, the pre-ledger e2e account, real data, KI-125 rows, other buckets.
    expect(await present(prev)).toBe(prevBefore);
    expect(await n(`SELECT count(*)::int AS n FROM cms_post WHERE slug = 'old-e2e-news'`)).toBe(1);
    expect(await n(`SELECT count(*)::int AS n FROM "user" WHERE id = ANY($1)`, [[real.user, real.oldE2e]])).toBe(2);
    expect(await n(`SELECT count(*)::int AS n FROM "user" WHERE username LIKE 'cmspmxq1x8et-%'`)).toBe(2);
    expect(await n(`SELECT count(*)::int AS n FROM cms_page WHERE id = $1`, [real.ki125Page])).toBe(1);
    expect(await n(`SELECT count(*)::int AS n FROM student WHERE id = $1`, [real.student])).toBe(1);
    expect(await n(`SELECT count(*)::int AS n FROM rate_limit_bucket`)).toBe(1);

    // audit_log: every earlier row unchanged (same digest over them), one summary row appended.
    const after = await auditDigest();
    expect(after.n).toBe(before.n + 1);
    const prior = await one<{ h: string }>(`SELECT md5(coalesce(string_agg(a::text, '|' ORDER BY a.id), '')) AS h FROM audit_log a WHERE a.id <= (SELECT max(id) FROM audit_log) - 1`);
    expect(prior.h).toBe(before.h);
    await expect(db.query(`DELETE FROM audit_log WHERE id = (SELECT min(id) FROM audit_log)`)).rejects.toThrow(); // still append-only
  });

  it("KI-140: every ERP and portal page has a record to open, from this run's fixtures alone", async () => {
    const run = await newRun();
    const app = join(ROOT, "src", "app");
    const missing: string[] = [];
    for (const [routes, lookups] of [[discover(app, "erp"), ERP_IDS], [discover(app, "portal").map((r) => r.replace("[studentId]", "x")), PORTAL_IDS]] as const) {
      expect(Object.keys(lookups).filter((r) => !routes.includes(r)), "lookups for pages that no longer exist").toEqual([]);
      for (const route of routes) {
        const needs = route.includes("[") || route in lookups;
        const rec = needs && lookups[route] ? ((await db.query<AuditRecord & Record<string, unknown>>(lookups[route])).rows[0] ?? null) : null;
        const url = auditUrl(route, needs, rec);
        if (!url || url.includes("[")) missing.push(route);
      }
    }
    expect(missing).toEqual([]);
    await cleanupRun(db, run.ledger, { actorLabel: "t" });
    expect(await present(run.ledger)).toBe(0);
  });

  it("KI-140: receipts stay undeletable outside the exact-id cleanup, also after one that rolled back", async () => {
    const run = await newRun();
    const receipt = run.ledger.rows.fee_payment!;
    const refused = () => expect(db.query(`DELETE FROM fee_payment WHERE id = ANY($1)`, [receipt])).rejects.toThrow();
    const { steps } = await planRunCleanup(db, run.ledger);
    const i = steps.findIndex((s) => s.table === "fee_payment");
    steps[i] = { ...steps[i]!, expected: 2 };
    await db.query("BEGIN");
    await expect(executeRunCleanup(db, steps)).rejects.toThrow(/fee_payment: removed 1, expected 2/);
    await db.query("ROLLBACK");
    await refused();
    const other = await newRun();
    await cleanupRun(db, other.ledger, { actorLabel: "t" });
    await refused();
    await cleanupRun(db, run.ledger, { actorLabel: "t" });
    expect(await present(run.ledger)).toBe(0);
  });

  it("a ledger naming another run's rows is refused before anything is deleted", async () => {
    const run = await newRun();
    const total = await present(run.ledger);
    const tampered = { ...run.ledger, rows: { ...run.ledger.rows, student: [...(run.ledger.rows.student ?? []), prev.rows.student![0]!] } };
    expect(validateLedger(tampered)).toHaveProperty("error");
    await expect(cleanupRun(db, tampered, { actorLabel: "t" })).rejects.toBeInstanceOf(CleanupStopped);
    expect(await present(run.ledger)).toBe(total);
    expect(await present(prev)).toBeGreaterThan(0);
    await cleanupRun(db, run.ledger, { actorLabel: "t" }); // the real ledger still cleans up
    expect(await present(run.ledger)).toBe(0);
  });

  it("ownership doubt (a non-e2e user created by a run account) stops the cleanup and rolls everything back", async () => {
    const run = await newRun();
    const total = await present(run.ledger);
    const stranger = cuid();
    await db.query(`INSERT INTO "user" (id, username, display_name, password_hash, updated_at) VALUES ($1, 'office.clerk', 'Office Clerk', $2, now())`, [stranger, hash]);
    await db.query(`INSERT INTO audit_log (actor_id, action, entity_type, entity_id) VALUES ($1, 'user.create', 'User', $2)`, [run.ledger.accounts[0], stranger]);
    await expect(cleanupRun(db, run.ledger, { actorLabel: "t" })).rejects.toThrow(/not an e2e account; nothing deleted/);
    expect(await present(run.ledger)).toBe(total);
    expect(await n(`SELECT count(*)::int AS n FROM "user" WHERE id = $1`, [stranger])).toBe(1);
  });

  it("an import window opened by someone else is never taken, even if a run account closed it", async () => {
    const run = await newRun();
    await db.query(`INSERT INTO student_import_window (id, opened_by_id, reason, expires_at, closed_by_id, closed_at, updated_at) VALUES ($1, $2, 'Real term import', now() + interval '20 minutes', $3, now(), now())`, [cuid(), real.user, run.ledger.accounts[0]]);
    await expect(planRunCleanup(db, run.ledger)).rejects.toThrow(/not opened by this run/);
    expect(await present(run.ledger)).toBe(ledgerIds(run.ledger).length);
  });

  it("a real row still pointing at a run row (foreign key) makes the delete fail and roll back — nothing removed", async () => {
    const run = await newRun();
    const total = await present(run.ledger);
    const g = run.ledger.rows.guardian![1]!; // family B's guardian (family A's already has the run's parent account)
    await db.query(`INSERT INTO "user" (id, username, display_name, password_hash, guardian_id, updated_at) VALUES ($1, 'real.parent', 'Real Parent', $2, $3, now())`, [cuid(), hash, g]);
    await expect(cleanupRun(db, run.ledger, { actorLabel: "t" })).rejects.toThrow();
    expect(await present(run.ledger)).toBe(total);
  });

  it("after a partial run (some rows already removed by their spec, UI rows never written) the cleanup still completes", async () => {
    const run = await newRun();
    // e.g. a spec's own afterAll removed rows, or a journey consumed them before failing.
    await db.query(`DELETE FROM payroll_slip WHERE id = ANY($1)`, [run.ledger.rows.payroll_slip]);
    await db.query(`DELETE FROM account_activation WHERE id = ANY($1)`, [run.ledger.rows.account_activation]);
    const removed = await cleanupRun(db, run.ledger, { actorLabel: "t" });
    expect(removed.payroll_slip).toBeUndefined();
    expect(await present(run.ledger)).toBe(0);
  });

  it("a count difference during the delete throws and the transaction is rolled back", async () => {
    const run = await newRun();
    const total = await present(run.ledger);
    const { steps } = await planRunCleanup(db, run.ledger);
    const i = steps.findIndex((s) => s.table === "student" && s.expected > 0);
    steps[i] = { ...steps[i]!, expected: steps[i]!.expected + 1 };
    await db.query("BEGIN");
    await expect(executeRunCleanup(db, steps)).rejects.toThrow(/removed \d+, expected \d+/);
    await db.query("ROLLBACK");
    expect(await present(run.ledger)).toBe(total);
  });

  it("delete order respects every RESTRICT / NO ACTION foreign key between the tables it touches (from the migrations)", async () => {
    const run = await newRun();
    const { steps } = await planRunCleanup(db, run.ledger);
    const tables = steps.map((s) => s.table);
    const sql = readdirSync(join(ROOT, "prisma", "migrations")).sort().map((d) => (existsSync(join(ROOT, "prisma", "migrations", d, "migration.sql")) ? readFileSync(join(ROOT, "prisma", "migrations", d, "migration.sql"), "utf8") : "")).join("\n").replace(/\s+/g, " ");
    const fks = [...sql.matchAll(/ALTER TABLE "([a-z_]+)" ADD CONSTRAINT "[^"]+" FOREIGN KEY \([^)]*\) REFERENCES "([a-z_]+)"\([^)]*\) ON DELETE (RESTRICT|NO ACTION)/g)].map((m) => ({ child: m[1]!, parent: m[2]! }));
    expect(fks.length).toBeGreaterThan(50);
    const violations = fks
      .filter((f) => f.child !== f.parent && tables.includes(f.child) && tables.includes(f.parent))
      .filter((f) => tables.lastIndexOf(f.child) > tables.indexOf(f.parent))
      .map((f) => `${f.child} → ${f.parent}`);
    expect(violations).toEqual([]);
    // Every table the setup records in the ledger is covered by the plan.
    for (const t of Object.keys(run.ledger.rows)) expect(tables, t).toContain(t);
    await cleanupRun(db, run.ledger, { actorLabel: "t" });
  });
});

describe("no broad deletes left in the e2e harness (source)", () => {
  it("every DELETE in tests/e2e is the exact-id plan, the run's own rate-limit subjects, website.spec's captured ids, public-details.spec's captured posts (exact titles), or enquiries.spec's one captured enquiry and its alerts", () => {
    const dir = join(ROOT, "tests", "e2e");
    const deletes = readdirSync(dir)
      .filter((f) => f.endsWith(".ts"))
      .flatMap((f) => [...readFileSync(join(dir, f), "utf8").matchAll(/DELETE FROM[^`"]*/g)].map((m) => `${f}: ${m[0].trim()}`));
    for (const d of deletes) {
      expect(d, d).not.toMatch(/LIKE|~|starts_with|position\(.*username/i);
      expect(d, d).toMatch(/^(run-cleanup\.ts: DELETE FROM$|e2e-clients\.ts: DELETE FROM rate_limit_bucket WHERE EXISTS \(SELECT 1 FROM unnest\(\$1::text\[\]\)|website\.spec\.ts: DELETE FROM cms_\w+ WHERE (id|album_id) = ANY\(\$1\)|website\.spec\.ts: DELETE FROM stored_file WHERE id = ANY\(\$1\) AND uploaded_by_id = \$2|enquiries\.spec\.ts: DELETE FROM notification WHERE dedupe_key = \$1$|enquiries\.spec\.ts: DELETE FROM admission_enquiry WHERE id = \$1 AND guardian_name = \$2$|public-details\.spec\.ts: DELETE FROM cms_post WHERE id = ANY\(\$1\) AND created_by_id = \$2 AND title = ANY\(\$3\)$|run-cleanup\.ts: DELETE FROM "\$\{s\.table\}")/);
    }
    expect(readFileSync(join(dir, "global-setup.ts"), "utf8")).not.toMatch(/DELETE FROM/);
  });
});
