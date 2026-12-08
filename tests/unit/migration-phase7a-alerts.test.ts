import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/** Offline review guard for migration 20261207000000 (KI-115: durable staff alert stage markers). */
const sql = readFileSync(new URL("../../prisma/migrations/20261207000000_phase7a_staff_alert_marker/migration.sql", import.meta.url), "utf8");
const code = sql
  .split("\n")
  .filter((l) => !l.trim().startsWith("--"))
  .join("\n");

describe("migration 20261207000000 (static review)", () => {
  it("one transaction with a lock timeout; marked for review", () => {
    expect(code.trimStart().startsWith("BEGIN;")).toBe(true);
    expect(code.trimEnd().endsWith("COMMIT;")).toBe(true);
    expect(code).toContain("SET LOCAL lock_timeout = '5s';");
    expect(sql).toMatch(/Review status: (DRAFT — awaiting the owner's SQL approval|SQL approved by the owner \d{4}-\d{2}-\d{2})\./);
  });
  it("expand-only: exactly one new table; nothing existing altered; no data written", () => {
    expect(code).not.toMatch(/\bDROP\b|\bRENAME\b|\bTRUNCATE\b|\bDELETE\b|\bUPDATE\b|\bINSERT\b|ALTER TABLE|ALTER COLUMN|NOT VALID|CONCURRENTLY|ALTER TYPE/i);
    expect([...code.matchAll(/CREATE TABLE "([a-z_]+)"/g)].map((m) => m[1])).toEqual(["staff_alert_marker"]);
    expect([...code.matchAll(/CREATE (?:UNIQUE )?INDEX "[a-z_]+" ON "([a-z_]+)"/g)].map((m) => m[1])).toEqual(["staff_alert_marker"]);
  });
  it("the de-duplication lives in the database: a unique alert key of staff-key shape", () => {
    expect(code).toContain(`CREATE UNIQUE INDEX "staff_alert_marker_alert_key_key" ON "staff_alert_marker"("alert_key");`);
    expect(code).toContain(`CONSTRAINT "staff_alert_marker_key_shape" CHECK ("alert_key" ~ '^[a-z]{2,20}:.+$')`);
    expect(code).toMatch(/"alert_key" VARCHAR\(120\) NOT NULL/);
  });
});
