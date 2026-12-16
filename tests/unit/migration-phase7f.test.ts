import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";

/** Offline review guard for migration 20261215000300 (Phase 7F-M1 student import window; owner decision 2026-12-15). */
const NAME = "20261215000300_phase7f_student_import_window";
const sql = readFileSync(new URL(`../../prisma/migrations/${NAME}/migration.sql`, import.meta.url), "utf8");
const code = sql
  .split("\n")
  .filter((l) => !l.trim().startsWith("--"))
  .join("\n");

describe("migration 20261215000300 — student import window (static review)", () => {
  it("one transaction with a lock timeout; marked for review; sorts after 7E", () => {
    expect(code.trimStart().startsWith("BEGIN;")).toBe(true);
    expect(code.trimEnd().endsWith("COMMIT;")).toBe(true);
    expect(code).toContain("SET LOCAL lock_timeout = '5s';");
    expect(sql).toMatch(/Review status: (AWAITING OWNER SQL APPROVAL|SQL approved by the owner \d{4}-\d{2}-\d{2})\./);
    const all = readdirSync(new URL("../../prisma/migrations/", import.meta.url)).filter((n) => /^\d{14}_/.test(n)).sort();
    expect(all.at(-1)).toBe(NAME);
    expect(all.indexOf(NAME)).toBeGreaterThan(all.indexOf("20261215000200_phase7e_records_events"));
  });
  it("expand-only: exactly one new table; no drop / delete / update / trigger / function", () => {
    expect([...code.matchAll(/CREATE TABLE "(\w+)"/g)].map((x) => x[1])).toEqual(["student_import_window"]);
    expect([...code.matchAll(/ALTER TABLE "(\w+)"/g)].map((x) => x[1]).every((t) => t === "student_import_window")).toBe(true);
    expect(code).not.toMatch(/\bDROP\b|\bTRUNCATE\b|\bDELETE FROM\b|\bUPDATE\s+"|CREATE TRIGGER|CREATE FUNCTION/);
  });
  it("CHECKs: a real reason, at most 30 minutes, closed after opened, closer only when closed; users RESTRICT", () => {
    expect(code).toContain("CHECK (reason = btrim(reason) AND char_length(reason) BETWEEN 10 AND 500)");
    expect(code).toContain("CHECK (expires_at > opened_at AND expires_at <= opened_at + interval '30 minutes')");
    expect(code).toContain("CHECK (closed_at IS NULL OR closed_at >= opened_at)");
    expect(code).toContain("CHECK (closed_by_id IS NULL OR closed_at IS NOT NULL)");
    expect(code).toContain(`FOREIGN KEY ("opened_by_id") REFERENCES "user"("id") ON DELETE RESTRICT`);
    expect(code).toContain(`FOREIGN KEY ("closed_by_id") REFERENCES "user"("id") ON DELETE RESTRICT`);
  });
});
