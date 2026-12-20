import { randomBytes } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import type { Prisma } from "@/generated/prisma/client";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { cutoffIsSafe, MIN_RETENTION_DAYS, PURGE_MAX_BATCH, PURGE_SQL, purgeBatch, purgeClosedEnquiriesTx, PurgeStopped, type PurgeRunner } from "@/modules/enquiries/enquiries.retention";

/**
 * Phase 8C-M3 — the enquiry retention purge (PHASE_8_PLAN §2.6a), proven OFFLINE: the purge's own SQL (the same
 * Prisma.sql objects the app runs) executes on an in-memory Postgres (PGlite) with EVERY migration applied — the
 * `admission_enquiry_closed` CHECK, the notification indexes and the append-only audit_log trigger included.
 * No network, no Test / Production database. The purge is not scheduled or called anywhere in the app.
 */
const ROOT = join(__dirname, "..", "..");
const DAY = 86_400_000;
let pg: PGlite;
const cuid = () => `c${randomBytes(12).toString("hex").slice(0, 23)}`;
const q = async <T,>(sql: string, params: unknown[] = []) => (await pg.query<T>(sql, params)).rows;
const runner: PurgeRunner = {
  rows: async <T,>(s: Prisma.Sql) => (await pg.query<T>(s.text, s.values as unknown[])).rows,
  exec: async (s: Prisma.Sql) => pg.query(s.text, s.values as unknown[]),
};
/** The purge inside a real transaction: COMMIT on success, ROLLBACK on any error (as prisma.$transaction does). */
async function purge(opts: { dryRun: boolean; batch?: number }, r: PurgeRunner = runner) {
  await pg.query("BEGIN");
  try {
    const out = await purgeClosedEnquiriesTx(r, opts);
    await pg.query("COMMIT");
    return out;
  } catch (e) {
    await pg.query("ROLLBACK");
    throw e;
  }
}

let userId: string;
/** An enquiry closed `closedDaysAgo` days ago (null → still open with the given status). */
async function enquiry(status: "NEW" | "CONTACTED" | "CLOSED", closedDaysAgo: number | null, opts: { alert?: boolean } = {}) {
  const id = cuid();
  await q(
    `INSERT INTO admission_enquiry (id, guardian_name, phone, child_name, class_sought, status, closed_at, created_at, updated_at)
     VALUES ($1, 'Synthetic Guardian', '+91 90000 00000', 'Synthetic Child', 'Class 1', $2::"EnquiryStatus", CASE WHEN $3::int IS NULL THEN NULL ELSE now() - ($3::int * interval '1 day') END, now() - interval '800 days', now())`,
    [id, status, closedDaysAgo],
  );
  if (opts.alert) await q(`INSERT INTO notification (id, user_id, type, title, body, link, channel, dedupe_key) VALUES ($1, $2, 'enquiry.new', 't', 'b', $3, 'IN_APP', $4)`, [cuid(), userId, `/erp/enquiries/${id}`, `enquiry:${id}`]);
  return id;
}
const exists = async (id: string) => (await q<{ n: number }>(`SELECT count(*)::int AS n FROM admission_enquiry WHERE id = $1`, [id]))[0]!.n === 1;
const alertCount = async () => (await q<{ n: number }>(`SELECT count(*)::int AS n FROM notification`))[0]!.n;
const auditDigest = async () => (await q<{ n: number; h: string }>(`SELECT count(*)::int AS n, md5(coalesce(string_agg(a::text, '|' ORDER BY a.id), '')) AS h FROM audit_log a`))[0]!;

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
  userId = cuid();
  await q(`INSERT INTO "user" (id, username, display_name, password_hash, updated_at) VALUES ($1, 'synthetic-officer', 'Synthetic officer', 'x', now())`, [userId]);
  // An audit row from "before" the purge, so the test can prove earlier rows stay unchanged.
  await q(`INSERT INTO audit_log (actor_label, action, entity_type) VALUES ('test', 'enquiry.create', 'AdmissionEnquiry')`);
}, 120_000);

beforeEach(async () => {
  await q(`DELETE FROM notification`);
  await q(`DELETE FROM admission_enquiry`);
});

describe("pure guards", () => {
  it("the cutoff must be at least 365 days before the database time", () => {
    const now = new Date("2026-12-17T00:00:00Z");
    expect(cutoffIsSafe(now, new Date("2025-12-17T00:00:00Z"))).toBe(true); // 12 months = 365 days
    expect(cutoffIsSafe(new Date("2028-12-17T00:00:00Z"), new Date("2027-12-17T00:00:00Z"))).toBe(true); // 366 (leap)
    expect(cutoffIsSafe(now, new Date(now.getTime() - (MIN_RETENTION_DAYS * DAY - 1)))).toBe(false);
    expect(cutoffIsSafe(now, now)).toBe(false);
    expect(cutoffIsSafe(now, new Date("2027-01-01T00:00:00Z"))).toBe(false); // cutoff in the future
    expect(cutoffIsSafe(new Date(NaN), new Date("2020-01-01T00:00:00Z"))).toBe(false);
  });

  it("batch is 1…500; anything else is 500", () => {
    expect([purgeBatch(1), purgeBatch(500), purgeBatch(37)]).toEqual([1, 500, 37]);
    for (const bad of [0, -1, 501, 1.5, "10", undefined, null, Number.NaN]) expect(purgeBatch(bad)).toBe(PURGE_MAX_BATCH);
  });
});

describe("the purge on a migrated Postgres (offline)", () => {
  it("deletes ONLY closed enquiries older than 12 months, with their alerts; keeps everything else", async () => {
    const old1 = await enquiry("CLOSED", 400, { alert: true });
    const old2 = await enquiry("CLOSED", 366);
    const recent = await enquiry("CLOSED", 300, { alert: true });
    const edge = await enquiry("CLOSED", 360); // inside 12 months
    const isNew = await enquiry("NEW", null, { alert: true });
    const contacted = await enquiry("CONTACTED", null);
    const before = await auditDigest();
    const r = await purge({ dryRun: false });
    expect(r).toMatchObject({ dryRun: false, due: 2, deleted: 2, alertsDeleted: 1 });
    expect(r.dryRun === false && [...r.deletedIds].sort()).toEqual([old1, old2].sort());
    for (const id of [old1, old2]) expect(await exists(id), id).toBe(false);
    for (const id of [recent, edge, isNew, contacted]) expect(await exists(id), id).toBe(true);
    expect(await alertCount()).toBe(2); // the alerts of `recent` and `isNew` remain
    // The purge core never writes to audit_log (the app appends one summary row in the same transaction).
    expect(await auditDigest()).toEqual(before);
  });

  it("an old enquiry that was reopened (closed_at cleared by the CHECK rule) is never deleted", async () => {
    const id = await enquiry("CLOSED", 500);
    await q(`UPDATE admission_enquiry SET status = 'CONTACTED', closed_at = NULL WHERE id = $1`, [id]);
    const r = await purge({ dryRun: false });
    expect(r).toMatchObject({ deleted: 0, due: 0 });
    expect(await exists(id)).toBe(true);
  });

  it("dry run: counts only, in a READ ONLY transaction (Postgres refuses any write)", async () => {
    const a = await enquiry("CLOSED", 400, { alert: true });
    const b = await enquiry("CLOSED", 800);
    const r = await purge({ dryRun: true });
    expect(r).toEqual({ dryRun: true, cutoff: expect.any(Date), due: 2 });
    expect([await exists(a), await exists(b), await alertCount()]).toEqual([true, true, 1]);
    // Proof the transaction really was read-only: a write inside it is refused.
    await pg.query("BEGIN");
    await purgeClosedEnquiriesTx(runner, { dryRun: true });
    await expect(pg.query(`DELETE FROM admission_enquiry WHERE id = $1`, [a])).rejects.toThrow(/read-only/i);
    await pg.query("ROLLBACK");
    expect(await exists(a)).toBe(true);
  });

  it("at most `batch` rows per run, oldest first; the next run continues", async () => {
    const ids = [];
    for (let i = 0; i < 5; i++) ids.push(await enquiry("CLOSED", 400 + i));
    const r1 = await purge({ dryRun: false, batch: 2 });
    expect(r1).toMatchObject({ due: 5, deleted: 2 });
    expect(r1.dryRun === false && [...r1.deletedIds].sort()).toEqual([ids[4], ids[3]].sort()); // the oldest two
    const r2 = await purge({ dryRun: false, batch: 500 });
    expect(r2).toMatchObject({ due: 3, deleted: 3 });
    for (const id of ids) expect(await exists(id)).toBe(false);
  });

  it("guarded delete: if the delete matches fewer rows than were selected, everything rolls back (PurgeStopped)", async () => {
    const a = await enquiry("CLOSED", 400, { alert: true });
    const b = await enquiry("CLOSED", 400, { alert: true });
    // Simulates a row changing between the select and the delete: the guarded delete sees one row fewer.
    const tampering: PurgeRunner = {
      exec: runner.exec,
      rows: async <T,>(s: Prisma.Sql) => {
        if (/^\s*DELETE FROM admission_enquiry/.test(s.text)) await pg.query(`UPDATE admission_enquiry SET status = 'CONTACTED', closed_at = NULL WHERE id = $1`, [b]);
        return runner.rows<T>(s);
      },
    };
    await expect(purge({ dryRun: false }, tampering)).rejects.toBeInstanceOf(PurgeStopped);
    // Rolled back: both enquiries and both alerts are still there, unchanged.
    expect([await exists(a), await exists(b), await alertCount()]).toEqual([true, true, 2]);
    expect((await q<{ status: string }>(`SELECT status::text FROM admission_enquiry WHERE id = $1`, [b]))[0]!.status).toBe("CLOSED");
  });

  it("refuses when the database clock gives a cutoff under 365 days (nothing deleted)", async () => {
    const a = await enquiry("CLOSED", 400);
    const badClock: PurgeRunner = {
      exec: runner.exec,
      rows: async <T,>(s: Prisma.Sql) => (s.text === PURGE_SQL.clock().text ? ([{ db_now: new Date("2026-12-17T00:00:00Z"), cutoff: new Date("2026-12-01T00:00:00Z") }] as T[]) : runner.rows<T>(s)),
    };
    await expect(purge({ dryRun: false }, badClock)).rejects.toThrow(/less than 365 days/);
    expect(await exists(a)).toBe(true);
  });

  it("the delete statements repeat the full predicate and use exact ids / keys only", () => {
    const del = PURGE_SQL.deleteDue(["x"], new Date()).text;
    expect(del).toMatch(/id = ANY\(\$1::text\[\]\) AND status = 'CLOSED' AND closed_at IS NOT NULL AND closed_at < \$2/);
    expect(PURGE_SQL.deleteAlerts(["enquiry:x"]).text).toMatch(/^DELETE FROM notification WHERE dedupe_key = ANY\(\$1::text\[\]\)/);
    expect(PURGE_SQL.selectDue(new Date(), 5).text).toMatch(/FOR UPDATE SKIP LOCKED/);
    for (const s of Object.values(PURGE_SQL).map((f) => (f as (...a: unknown[]) => Prisma.Sql)(["x"], new Date(), 1).text)) expect(s).not.toMatch(/audit_log|LIKE|TRUNCATE/i);
  });
});

describe("not scheduled or activated anywhere", () => {
  // src/generated is Prisma's generated client (17 MB, no application code); skipped like migration-phase7b's scan.
  const files = (dir: string): string[] =>
    readdirSync(dir).flatMap((f) => (statSync(join(dir, f)).isDirectory() ? (f === "generated" ? [] : files(join(dir, f))) : [join(dir, f)]));
  it("no source file outside the retention module imports or calls the purge", () => {
    for (const f of files(join(ROOT, "src")).filter((f) => /\.(ts|tsx)$/.test(f) && !f.endsWith("enquiries.retention.ts"))) {
      const src = readFileSync(f, "utf8");
      expect(src, f).not.toMatch(/enquiries\.retention|runEnquiryRetentionPurge|purgeClosedEnquiriesTx/);
    }
    expect(readFileSync(join(ROOT, "src", "app", "api", "cron", "cleanup", "route.ts"), "utf8")).not.toMatch(/enquir/i);
  });
});
