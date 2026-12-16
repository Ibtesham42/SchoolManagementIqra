import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/** Offline review guard for migration 20261215000100 (Phase 7D-M1, PHASE_7_PLAN.md §5 migration H). */
const sql = readFileSync(new URL("../../prisma/migrations/20261215000100_phase7d_inventory/migration.sql", import.meta.url), "utf8");
const code = sql
  .split("\n")
  .filter((l) => !l.trim().startsWith("--"))
  .join("\n");
const TABLES = ["inventory_category", "inventory_location", "inventory_vendor", "inventory_item", "inventory_stock", "inventory_movement", "asset", "asset_event", "asset_maintenance", "asset_disposal"];

describe("migration 20261215000100 — inventory & assets (static review)", () => {
  it("one transaction with a lock timeout; marked for review", () => {
    expect(code.trimStart().startsWith("BEGIN;")).toBe(true);
    expect(code.trimEnd().endsWith("COMMIT;")).toBe(true);
    expect(code).toContain("SET LOCAL lock_timeout = '5s';");
    expect(sql).toMatch(/Review status: (AWAITING OWNER SQL APPROVAL|SQL approved by the owner \d{4}-\d{2}-\d{2})\./);
  });
  it("expand-only: exactly the ten new tables; alters only them; no drop / delete / update / trigger", () => {
    expect([...code.matchAll(/CREATE TABLE "(\w+)"/g)].map((x) => x[1]).toSorted()).toEqual(TABLES.toSorted());
    const altered = [...code.matchAll(/ALTER TABLE "(\w+)"/g)].map((x) => x[1]);
    expect(altered.every((t) => TABLES.includes(t))).toBe(true);
    expect(code).not.toMatch(/\bDROP\b|\bTRUNCATE\b|\bDELETE FROM\b|\bUPDATE\s+"|CREATE TRIGGER|CREATE FUNCTION/);
  });
  it("stock invariants: on-hand never negative; signs by kind; one reversal per movement; transfers paired", () => {
    expect(code).toContain(`CHECK ("quantity" >= 0 AND "version" >= 1)`);
    expect(code).toContain(`"balance_after" >= 0`);
    expect(code).toContain(`("kind" NOT IN ('ISSUE', 'TRANSFER_OUT', 'WRITE_OFF') OR "quantity" < 0)`);
    expect(code).toContain(`CREATE UNIQUE INDEX "inventory_movement_reverses_id_key" ON "inventory_movement"("reverses_id");`);
    expect(code).toMatch(/inventory_movement_transfer" CHECK \(\("kind" IN \('TRANSFER_OUT', 'TRANSFER_IN'\)\) = \("transfer_group_id" IS NOT NULL\)\)/);
    expect(code).toMatch(/inventory_movement_reason" CHECK \("kind" NOT IN \('ADJUSTMENT', 'WRITE_OFF', 'REVERSAL'\)/);
  });
  it("disposal maker-checker and one live disposal per asset; unique asset tag", () => {
    expect(code).toContain(`CHECK ("decided_by_id" IS NULL OR "proposed_by_id" IS NULL OR "decided_by_id" <> "proposed_by_id")`);
    expect(code).toContain(`CREATE UNIQUE INDEX "asset_disposal_live_key" ON "asset_disposal"("asset_id") WHERE (status IN ('PROPOSED', 'APPROVED'));`);
    expect(code).toContain(`CREATE UNIQUE INDEX "asset_asset_tag_key" ON "asset"("asset_tag");`);
  });
});
