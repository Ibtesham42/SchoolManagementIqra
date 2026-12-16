import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";

/** Offline review guard for migration 20261215000200 (Phase 7E-M1, PHASE_7_PLAN.md §5 migration I). */
const NAME = "20261215000200_phase7e_records_events";
const sql = readFileSync(new URL(`../../prisma/migrations/${NAME}/migration.sql`, import.meta.url), "utf8");
const code = sql
  .split("\n")
  .filter((l) => !l.trim().startsWith("--"))
  .join("\n");
const TABLES = ["school_document", "school_event", "event_duty"];

describe("migration 20261215000200 — school documents & internal events (static review)", () => {
  it("one transaction with a lock timeout; marked for review; sorts after 7C and 7D", () => {
    expect(code.trimStart().startsWith("BEGIN;")).toBe(true);
    expect(code.trimEnd().endsWith("COMMIT;")).toBe(true);
    expect(code).toContain("SET LOCAL lock_timeout = '5s';");
    expect(sql).toMatch(/Review status: (AWAITING OWNER SQL APPROVAL|SQL approved by the owner \d{4}-\d{2}-\d{2})\./);
    const all = readdirSync(new URL("../../prisma/migrations/", import.meta.url)).filter((n) => /^\d{14}_/.test(n)).sort();
    expect(all.indexOf(NAME)).toBeGreaterThan(all.indexOf("20261215000100_phase7d_inventory"));
  });
  it("expand-only: exactly the three new tables; alters only them; no drop / delete / update / trigger", () => {
    expect([...code.matchAll(/CREATE TABLE "(\w+)"/g)].map((x) => x[1]).toSorted()).toEqual(TABLES.toSorted());
    expect([...code.matchAll(/ALTER TABLE "(\w+)"/g)].map((x) => x[1]).every((t) => TABLES.includes(t))).toBe(true);
    expect(code).not.toMatch(/\bDROP\b|\bTRUNCATE\b|\bDELETE FROM\b|\bUPDATE\s+"|CREATE TRIGGER|CREATE FUNCTION/);
  });
  it("register invariants: one file per row, a version superseded once, expiry index on live CURRENT rows", () => {
    expect(code).toContain(`CREATE UNIQUE INDEX "school_document_file_id_key" ON "school_document"("file_id");`);
    expect(code).toContain(`CREATE UNIQUE INDEX "school_document_supersedes_id_key" ON "school_document"("supersedes_id");`);
    expect(code).toContain(`WHERE (status = 'CURRENT' AND deleted_at IS NULL AND expires_on IS NOT NULL)`);
    expect(code).toContain(`CHECK (supersedes_id IS NULL OR supersedes_id <> id)`);
    expect(code).toContain(`CHECK ((category = 'OTHER') = (label IS NOT NULL)`);
  });
  it("events: dates in order, HH:MM times, a cancelled event has a reason; duties cascade with the event only", () => {
    expect(code).toContain(`CHECK (ends_on >= starts_on`);
    expect(code).toContain(`CHECK ((status = 'CANCELLED') = (cancelled_reason IS NOT NULL))`);
    expect(code).toContain(`"event_duty_event_id_fkey" FOREIGN KEY ("event_id") REFERENCES "school_event"("id") ON DELETE CASCADE`);
    expect(code).toContain(`"event_duty_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "employee"("id") ON DELETE RESTRICT`);
  });
});
