import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/** Offline review guard for migration 20261130000000 (Phase 7A-M1, PHASE_7_PLAN.md §5 migration E). */
const sql = readFileSync(new URL("../../prisma/migrations/20261130000000_phase7a_transport/migration.sql", import.meta.url), "utf8");
const code = sql
  .split("\n")
  .filter((l) => !l.trim().startsWith("--"))
  .join("\n");

const TABLES = ["transport_vehicle", "vehicle_document", "transport_crew", "transport_fare_slab", "transport_route", "transport_stop", "student_transport"];

describe("migration 20261130000000 (static review)", () => {
  it("one transaction with a lock timeout; marked for review", () => {
    expect(code.trimStart().startsWith("BEGIN;")).toBe(true);
    expect(code.trimEnd().endsWith("COMMIT;")).toBe(true);
    expect(code).toContain("SET LOCAL lock_timeout = '5s';");
    expect(sql).toMatch(/Review status: (DRAFT — awaiting the owner's SQL approval|SQL approved by the owner \d{4}-\d{2}-\d{2})\./);
  });

  it("expand-only: seven new tables; nothing existing altered; no data written", () => {
    // ("DROP" alone is a TransportMode value, so the check names DROP statements.)
    expect(code).not.toMatch(/\bDROP\s+(?:TABLE|TYPE|INDEX|CONSTRAINT|COLUMN|DEFAULT|NOT NULL|SCHEMA|VIEW|FUNCTION|TRIGGER)\b|\bRENAME\b|\bTRUNCATE\b|\bDELETE\s+FROM\b|\bUPDATE\s+"|\bINSERT\b|ALTER COLUMN|ADD COLUMN|NOT VALID|CONCURRENTLY|ALTER TYPE/i);
    expect([...code.matchAll(/CREATE TABLE "([a-z_]+)"/g)].map((m) => m[1])).toEqual(TABLES);
    const altered = [...new Set([...code.matchAll(/ALTER TABLE "([a-z_]+)"/g)].map((m) => m[1]))];
    expect(altered.every((t) => TABLES.includes(t))).toBe(true);
    expect([...code.matchAll(/CREATE (?:UNIQUE )?INDEX "[a-z_]+" ON "([a-z_]+)"/g)].every((m) => TABLES.includes(m[1]))).toBe(true);
  });

  it("the invariants live in the database: one live allocation, one current document per type, unique licence and plate", () => {
    expect(code).toContain(`CREATE UNIQUE INDEX "student_transport_live_key" ON "student_transport"("student_id", "academic_session_id") WHERE (status = 'LIVE'::"TransportAllocationStatus");`);
    expect(code).toContain(`CREATE UNIQUE INDEX "vehicle_document_current_key" ON "vehicle_document"("vehicle_id", "type") WHERE (superseded_at IS NULL) AND (deleted_at IS NULL) AND (type <> 'OTHER'::"VehicleDocumentType");`);
    expect(code).toContain(`CREATE UNIQUE INDEX "transport_crew_active_licence_key" ON "transport_crew"("licence_no") WHERE ((licence_no IS NOT NULL) AND is_active);`);
    expect(code).toContain(`CREATE UNIQUE INDEX "transport_vehicle_live_reg_key" ON "transport_vehicle"("registration_no") WHERE (deleted_at IS NULL);`);
    expect(code).toContain(`CREATE UNIQUE INDEX "transport_stop_route_id_sequence_key" ON "transport_stop"("route_id", "sequence");`);
  });

  it("composite FKs keep an allocation's enrollment, route and stop in one session, and the stop on its route", () => {
    expect(code).toContain(`FOREIGN KEY ("student_id", "academic_session_id") REFERENCES "student_enrollment"("student_id", "academic_session_id") ON DELETE RESTRICT`);
    expect(code).toContain(`FOREIGN KEY ("route_id", "academic_session_id") REFERENCES "transport_route"("id", "academic_session_id") ON DELETE RESTRICT`);
    expect(code).toContain(`FOREIGN KEY ("stop_id", "route_id") REFERENCES "transport_stop"("id", "route_id") ON DELETE RESTRICT`);
    expect(code).toContain(`FOREIGN KEY ("fare_slab_id", "academic_session_id") REFERENCES "transport_fare_slab"("id", "academic_session_id") ON DELETE RESTRICT`);
    // Files are never removed under a document; actor FKs only ever SET NULL.
    expect(code).toContain(`ALTER TABLE "vehicle_document" ADD CONSTRAINT "vehicle_document_file_id_fkey" FOREIGN KEY ("file_id") REFERENCES "stored_file"("id") ON DELETE RESTRICT`);
    for (const m of code.matchAll(/FOREIGN KEY \("[a-z_]+"\) REFERENCES "user"\("id"\) ON DELETE (\w+ ?\w*)/g)) expect(m[1]).toBe("SET NULL");
  });

  it("money is numeric(12,2); dates are date; no float columns", () => {
    expect(code).toContain(`"amount" DECIMAL(12,2) NOT NULL`);
    expect(code).toContain(`"one_way_amount" DECIMAL(12,2)`);
    expect(code).not.toMatch(/DOUBLE PRECISION|\bREAL\b|\bFLOAT/i);
    expect(code).toContain(`"start_on" DATE NOT NULL`);
    expect(code).toContain(`"expires_on" DATE`);
  });

  it("28 hand-written CHECKs, including the crew identity, the driver licence and the ENDED state", () => {
    const checks = [...code.matchAll(/ADD CONSTRAINT "([a-z_]+)" CHECK/g)].map((m) => m[1]);
    expect(checks).toHaveLength(28);
    expect(new Set(checks).size).toBe(28);
    expect(code).toContain(`CHECK (("employee_id" IS NULL) <> ("external_name" IS NULL))`);
    expect(code).toContain(`CHECK ("role" <> 'DRIVER' OR ("licence_no" IS NOT NULL AND "licence_expires_on" IS NOT NULL))`);
    expect(code).toContain(`CHECK (("status" = 'ENDED') = ("end_on" IS NOT NULL AND "ended_at" IS NOT NULL))`);
    expect(code).toContain(`CHECK ("seating_capacity" BETWEEN 1 AND 100)`);
    expect(code).toContain(`CHECK ("amount" >= 0 AND ("one_way_amount" IS NULL OR "one_way_amount" >= 0))`);
  });
});
