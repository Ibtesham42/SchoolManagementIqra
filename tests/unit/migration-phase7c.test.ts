import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/** Offline review guard for migration 20261215000000 (Phase 7C-M1, PHASE_7_PLAN.md §5 migration G). */
const DIR = "20261215000000_phase7c_certificates";
const sql = readFileSync(new URL(`../../prisma/migrations/${DIR}/migration.sql`, import.meta.url), "utf8");
const code = sql
  .split("\n")
  .filter((l) => !l.trim().startsWith("--"))
  .join("\n");

describe("migration 20261215000000 — certificates (static review)", () => {
  it("one transaction with a lock timeout; marked for review; sorts after every 7B migration and before 7D", () => {
    expect(code.trimStart().startsWith("BEGIN;")).toBe(true);
    expect(code.trimEnd().endsWith("COMMIT;")).toBe(true);
    expect(code).toContain("SET LOCAL lock_timeout = '5s';");
    expect(sql).toMatch(/Review status: (AWAITING OWNER SQL APPROVAL|SQL approved by the owner \d{4}-\d{2}-\d{2})\./);
    const dirs = readdirSync(new URL("../../prisma/migrations/", import.meta.url)).filter((d) => /^\d{14}_/.test(d)).toSorted();
    expect(dirs.indexOf(DIR)).toBeLessThan(dirs.indexOf("20261215000100_phase7d_inventory"));
    expect(dirs.indexOf(DIR)).toBeGreaterThan(dirs.indexOf("20261210000100_phase7b_library"));
  });

  it("expand-only: creates one table and its enums; never alters, drops or truncates an existing object", () => {
    expect(code.match(/CREATE TABLE "(\w+)"/g)).toEqual(['CREATE TABLE "certificate"']);
    expect(code).not.toMatch(/\bDROP\b|\bTRUNCATE\b|\bDELETE FROM\b|\bUPDATE\s+"|ALTER TABLE "(?!certificate")/);
    expect(code).not.toMatch(/CREATE TRIGGER|CREATE FUNCTION/);
  });

  it("the plan's invariants: serial unique per type among originals; one live original TC per student; TC maker ≠ checker", () => {
    expect(code).toContain(`CREATE UNIQUE INDEX "certificate_original_serial_key" ON "certificate"("type", "serial_no") WHERE (copy_kind = 'ORIGINAL' AND serial_no IS NOT NULL);`);
    expect(code).toContain(`CREATE UNIQUE INDEX "certificate_live_tc_key" ON "certificate"("student_id") WHERE (type = 'TRANSFER' AND copy_kind = 'ORIGINAL' AND status <> 'CANCELLED' AND deleted_at IS NULL);`);
    expect(code).toMatch(/certificate_tc_maker_checker" CHECK \("type" <> 'TRANSFER' OR "copy_kind" <> 'ORIGINAL' OR "issued_by_id" IS NULL OR "prepared_by_id" IS NULL OR "issued_by_id" <> "prepared_by_id"\)/);
    expect(code).toMatch(/certificate_serial" CHECK \(\("status" = 'DRAFT'\) = \("serial_no" IS NULL\)/);
    expect(code).toMatch(/certificate_issued" CHECK \("status" <> 'ISSUED' OR \("snapshot" IS NOT NULL AND "document_id" IS NOT NULL AND "issued_at" IS NOT NULL\)\)/);
    expect(code).toMatch(/certificate_duplicate" CHECK \(\("copy_kind" = 'DUPLICATE'\) = \("duplicate_of_id" IS NOT NULL\)/);
  });

  it("foreign keys: the enrollment (student + session) and the stored document are RESTRICT; actors SET NULL", () => {
    expect(code).toContain(`FOREIGN KEY ("student_id", "academic_session_id") REFERENCES "student_enrollment"("student_id", "academic_session_id") ON DELETE RESTRICT`);
    expect(code).toContain(`FOREIGN KEY ("document_id") REFERENCES "generated_document"("id") ON DELETE RESTRICT`);
    for (const c of ["prepared_by_id", "issued_by_id", "cancelled_by_id"]) expect(code).toContain(`FOREIGN KEY ("${c}") REFERENCES "user"("id") ON DELETE SET NULL`);
  });
});
