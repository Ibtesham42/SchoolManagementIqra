import { createHash, randomBytes } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { hashIdentifierWith } from "@/lib/crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * Offline review guard for migration 20261222000000 (Phase 9-M1 public assistant; PHASE_9_MIGRATION_REVIEW.md).
 * Static checks on the SQL, then the real thing in an in-memory Postgres (PGlite) with EVERY migration applied: CHECKs
 * refuse bad rows, the full-text index exists and ranks a published passage. No network, no Test / Production database.
 */
const ROOT = join(__dirname, "..", "..");
const NAME = "20261222000000_phase9_assistant";
const sql = readFileSync(join(ROOT, "prisma", "migrations", NAME, "migration.sql"), "utf8");
const code = sql
  .split(/\r?\n/)
  .filter((l) => !l.trim().startsWith("--"))
  .join("\n");
const TABLES = ["assistant_knowledge", "assistant_chunk", "assistant_faq", "assistant_message"];

describe("migration 20261222000000 — public assistant (static review)", () => {
  it("one transaction with a lock timeout; marked for review; the latest migration, after Phase 8", () => {
    expect(code.trimStart().startsWith("BEGIN;")).toBe(true);
    expect(code.trimEnd().endsWith("COMMIT;")).toBe(true);
    expect(code).toContain("SET LOCAL lock_timeout = '5s';");
    expect(sql).toMatch(/Review status: (AWAITING OWNER SQL APPROVAL|SQL approved by the owner \d{4}-\d{2}-\d{2})\./);
    const all = readdirSync(join(ROOT, "prisma", "migrations")).filter((n) => /^\d{14}_/.test(n)).sort();
    expect(all.at(-1)).toBe(NAME);
    expect(all.indexOf(NAME)).toBeGreaterThan(all.indexOf("20261216000000_phase8_cms"));
  });

  it("expand-only: exactly four new tables; no existing table altered; no drop / delete / update / trigger / function", () => {
    expect([...code.matchAll(/CREATE TABLE "(\w+)"/g)].map((x) => x[1])).toEqual(TABLES);
    const altered = [...new Set([...code.matchAll(/ALTER TABLE "(\w+)"/g)].map((x) => x[1]!))];
    expect(altered.filter((t) => !TABLES.includes(t))).toEqual([]);
    expect([...code.matchAll(/ON "(\w+)"/g)].every((x) => TABLES.includes(x[1]!))).toBe(true);
    expect(code).not.toMatch(/\bDROP\b|\bTRUNCATE\b|\bDELETE FROM\b|\bUPDATE\s+"|CREATE TRIGGER|CREATE FUNCTION|\bINSERT INTO\b|ADD COLUMN/);
  });

  it("no foreign key to any ERP table: the only one is chunk → knowledge (CASCADE)", () => {
    const fks = [...code.matchAll(/ALTER TABLE "(\w+)" ADD CONSTRAINT "\w+" FOREIGN KEY \("(\w+)"\) REFERENCES "(\w+)"\("id"\) ON DELETE (\w+)/g)].map((m) => `${m[1]}.${m[2]}→${m[3]}:${m[4]}`);
    expect(fks).toEqual(["assistant_chunk.knowledge_id→assistant_knowledge:CASCADE"]);
  });

  it("the review packet carries this file's SHA-256", () => {
    const sha = createHash("sha256").update(readFileSync(join(ROOT, "prisma", "migrations", NAME, "migration.sql"))).digest("hex");
    expect(readFileSync(join(ROOT, "docs", "PHASE_9_MIGRATION_REVIEW.md"), "utf8")).toContain(sha);
  });
});

describe("migration 20261222000000 — applied in PGlite after every earlier migration", () => {
  let pg: PGlite;
  const id = () => `c${randomBytes(12).toString("hex").slice(0, 23)}`;
  const refuses = async (text: string, params: unknown[] = []) => {
    await expect(pg.query(text, params)).rejects.toThrow(/violates check constraint|violates foreign key|violates unique/);
  };

  beforeAll(async () => {
    let vector: unknown;
    try {
      ({ vector } = await import("@electric-sql/pglite/vector"));
    } catch {
      /* optional */
    }
    pg = new PGlite(vector ? { extensions: { vector: vector as never } } : {});
    const dirs = readdirSync(join(ROOT, "prisma", "migrations")).filter((d) => existsSync(join(ROOT, "prisma", "migrations", d, "migration.sql"))).sort();
    for (const d of dirs) await pg.exec(readFileSync(join(ROOT, "prisma", "migrations", d, "migration.sql"), "utf8"));
  }, 180_000);
  afterAll(async () => pg?.close());

  it("knowledge CHECKs: non-blank, source / source_ref pairing, published needs published_at", async () => {
    const ins = `INSERT INTO assistant_knowledge (id, title, body, source, source_ref, status, published_at, updated_at) VALUES ($1, $2, $3, $4::"AssistantSource", $5, $6::"AssistantStatus", $7, now())`;
    await pg.query(ins, [id(), "Admissions", "Admissions open in April.", "MANUAL", null, "PUBLISHED", new Date()]);
    await refuses(ins, [id(), "  ", "x", "MANUAL", null, "DRAFT", null]);
    await refuses(ins, [id(), "t", "x", "MANUAL", "cms-1", "DRAFT", null]);
    await refuses(ins, [id(), "t", "x", "CMS", null, "DRAFT", null]);
    await refuses(ins, [id(), "t", "x", "MANUAL", null, "PUBLISHED", null]);
    await pg.query(ins, [id(), "From the CMS", "Text", "CMS", "cmspost1", "DRAFT", null]);
    await refuses(ins, [id(), "dup", "Text", "CMS", "cmspost1", "DRAFT", null]);
  });

  it("exactly 16 CHECK constraints on the assistant tables (the count scripts/db-check.ts verifies)", async () => {
    const r = await pg.query<{ n: number }>(`SELECT count(*)::int AS n FROM pg_constraint con JOIN pg_class t ON t.oid = con.conrelid WHERE con.contype = 'c' AND t.relname = ANY($1)`, [TABLES]);
    expect(r.rows[0]?.n).toBe(16);
    expect(readFileSync(join(ROOT, "scripts", "db-check.ts"), "utf8")).toContain('c.rows[0]?.n === "16"');
  });

  it("message CHECKs: feedback ±1, hex HMAC, non-negative latency", async () => {
    const ins = `INSERT INTO assistant_message (id, visitor_id, ip_hmac, question, kind, latency_ms, feedback, updated_at) VALUES ($1, 'v1', $2, 'q', 'FAQ', $3, $4, now())`;
    const hmac = "a".repeat(32); // lib/crypto hashIdentifier: HMAC-SHA256 hex, first 32 characters
    await pg.query(ins, [id(), hmac, 12, 1]);
    await pg.query(ins, [id(), hashIdentifierWith("unit-secret", "203.0.113.7"), 5, null]); // the real format the app stores
    await refuses(ins, [id(), hmac, 12, 2]);
    await refuses(ins, [id(), "not-hex", 12, null]);
    await refuses(ins, [id(), hmac, -1, null]);
  });

  it("chunks cascade with their knowledge item, and the full-text index ranks a matching passage", async () => {
    const k = id();
    await pg.query(`INSERT INTO assistant_knowledge (id, title, body, status, published_at, updated_at) VALUES ($1, 'Transport', 'School buses run on six routes.', 'PUBLISHED', now(), now())`, [k]);
    await pg.query(`INSERT INTO assistant_chunk (id, knowledge_id, ordinal, text, updated_at) VALUES ($1, $2, 0, 'School buses run on six routes covering the city.', now())`, [id(), k]);
    await refuses(`INSERT INTO assistant_chunk (id, knowledge_id, ordinal, text, updated_at) VALUES ($1, $2, -1, 'x', now())`, [id(), k]);
    const idx = await pg.query<{ indexdef: string }>(`SELECT indexdef FROM pg_indexes WHERE indexname = 'assistant_chunk_fts_idx'`);
    expect(idx.rows[0]?.indexdef).toMatch(/USING gin \(to_tsvector\('english'::regconfig, text\)\)/);
    const hit = await pg.query<{ n: number }>(`SELECT count(*)::int AS n FROM assistant_chunk WHERE to_tsvector('english', text) @@ websearch_to_tsquery('english', 'which routes cover the city')`);
    expect(hit.rows[0]?.n).toBe(1);
    await pg.query(`DELETE FROM assistant_knowledge WHERE id = $1`, [k]);
    const left = await pg.query<{ n: number }>(`SELECT count(*)::int AS n FROM assistant_chunk WHERE knowledge_id = $1`, [k]);
    expect(left.rows[0]?.n).toBe(0);
  });
});
