import { randomBytes } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import type { Prisma } from "@/generated/prisma/client";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { LOG_PURGE_MAX_BATCH, LOG_RETENTION_DAYS, logCutoffIsSafe, logPurgeBatch, purgeAssistantLogTx, type LogPurgeRunner } from "@/modules/assistant/assistant.retention";

/**
 * Phase 9-M2 — the chat-log retention purge, proven OFFLINE: the purge's own SQL runs on an in-memory Postgres (PGlite)
 * with EVERY migration applied (Phase 9 CHECKs and the append-only audit_log trigger included). No network, no Test /
 * Production database. The purge is not scheduled or called anywhere in the app (P9-O7 pending).
 */
const ROOT = join(__dirname, "..", "..");
const DAY = 86_400_000;
let pg: PGlite;
const cuid = () => `c${randomBytes(12).toString("hex").slice(0, 23)}`;
const q = async <T,>(sql: string, params: unknown[] = []) => (await pg.query<T>(sql, params)).rows;
const runner: LogPurgeRunner = {
  rows: async <T,>(s: Prisma.Sql) => (await pg.query<T>(s.text, s.values as unknown[])).rows,
  exec: async (s: Prisma.Sql) => pg.query(s.text, s.values as unknown[]),
};
async function purge(opts: { dryRun: boolean; batch?: number }) {
  await pg.query("BEGIN");
  try {
    const out = await purgeAssistantLogTx(runner, opts);
    await pg.query("COMMIT");
    return out;
  } catch (e) {
    await pg.query("ROLLBACK");
    throw e;
  }
}
async function message(daysAgo: number) {
  const id = cuid();
  await q(
    `INSERT INTO assistant_message (id, visitor_id, ip_hmac, question, kind, sources, latency_ms, created_at, updated_at)
     VALUES ($1, 'synthetic-visitor', $2, 'when does school start', 'FALLBACK', '{}', 5, now() - ($3::int * interval '1 day'), now())`,
    [id, "0".repeat(32), daysAgo],
  );
  return id;
}
const exists = async (id: string) => (await q<{ n: number }>(`SELECT count(*)::int AS n FROM assistant_message WHERE id = $1`, [id]))[0]!.n === 1;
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
  await q(`INSERT INTO audit_log (actor_label, action, entity_type) VALUES ('test', 'assistant.faq_create', 'AssistantFaq')`);
}, 120_000);

beforeEach(async () => {
  await q(`DELETE FROM assistant_message`);
});

describe("pure guards", () => {
  it("the cutoff must be at least 90 days before the database time", () => {
    const now = new Date("2026-12-22T00:00:00Z");
    expect(logCutoffIsSafe(now, new Date(now.getTime() - LOG_RETENTION_DAYS * DAY))).toBe(true);
    expect(logCutoffIsSafe(now, new Date(now.getTime() - (LOG_RETENTION_DAYS * DAY - 1)))).toBe(false);
    expect(logCutoffIsSafe(now, now)).toBe(false);
    expect(logCutoffIsSafe(new Date(NaN), new Date("2020-01-01T00:00:00Z"))).toBe(false);
  });
  it("batch is 1…5000; anything else is 5000", () => {
    expect([logPurgeBatch(1), logPurgeBatch(5000), logPurgeBatch(37)]).toEqual([1, 5000, 37]);
    for (const bad of [0, -1, 5001, 1.5, "10", undefined, null, Number.NaN]) expect(logPurgeBatch(bad)).toBe(LOG_PURGE_MAX_BATCH);
  });
});

describe("the purge on a migrated Postgres (offline)", () => {
  it("deletes ONLY chat-log rows older than 90 days; never writes audit_log", async () => {
    const old1 = await message(91);
    const old2 = await message(400);
    const recent = await message(89);
    const today = await message(0);
    const before = await auditDigest();
    expect(await purge({ dryRun: false })).toMatchObject({ dryRun: false, due: 2, deleted: 2 });
    for (const id of [old1, old2]) expect(await exists(id), id).toBe(false);
    for (const id of [recent, today]) expect(await exists(id), id).toBe(true);
    expect(await auditDigest()).toEqual(before);
  });

  it("dry run: counts only, in a READ ONLY transaction", async () => {
    const a = await message(100);
    expect(await purge({ dryRun: true })).toEqual({ dryRun: true, cutoff: expect.any(Date), due: 1 });
    expect(await exists(a)).toBe(true);
    await pg.query("BEGIN");
    await purgeAssistantLogTx(runner, { dryRun: true });
    await expect(pg.query(`DELETE FROM assistant_message WHERE id = $1`, [a])).rejects.toThrow(/read-only/i);
    await pg.query("ROLLBACK");
    expect(await exists(a)).toBe(true);
  });

  it("at most `batch` rows per run, oldest first; the next run continues", async () => {
    const ids = [];
    for (let i = 0; i < 5; i++) ids.push(await message(100 + i));
    expect(await purge({ dryRun: false, batch: 2 })).toMatchObject({ due: 5, deleted: 2 });
    expect([await exists(ids[4]!), await exists(ids[3]!), await exists(ids[0]!)]).toEqual([false, false, true]);
    expect(await purge({ dryRun: false })).toMatchObject({ due: 3, deleted: 3 });
    for (const id of ids) expect(await exists(id)).toBe(false);
  });

  it("nothing due → nothing deleted", async () => {
    const id = await message(10);
    expect(await purge({ dryRun: false })).toMatchObject({ due: 0, deleted: 0 });
    expect(await exists(id)).toBe(true);
  });
});

describe("not activated", () => {
  it("no source file outside the retention module imports or calls the purge; the cron route doesn't mention it (P9-O7 pending)", () => {
    const walk = (d: string): string[] => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(d, e.name)) : [join(d, e.name)]));
    const hits = walk(join(ROOT, "src")).filter((f) => /\.(ts|tsx)$/.test(f) && !f.endsWith("assistant.retention.ts") && /assistant\.retention|runAssistantLogPurge|purgeAssistantLogTx/.test(readFileSync(f, "utf8")));
    expect(hits).toEqual([]);
    expect(readFileSync(join(ROOT, "src", "app", "api", "cron", "cleanup", "route.ts"), "utf8")).not.toMatch(/assistant/i);
  });
});
