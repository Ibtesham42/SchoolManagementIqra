-- Phase 7D-M1: inventory & assets (PHASE_7_PLAN.md §5 migration H; O16–O19; ADR-053). Generated offline by
-- `prisma migrate diff --from-schema <previous schema> --to-schema prisma/schema.prisma --script` (no database touched),
-- then hand-edited: one transaction, lock_timeout, CHECKs.
-- Expand-only: nine enums and ten new tables with their indexes, foreign keys and CHECKs. Existing tables: only NEW
-- foreign keys pointing at employee and "user" (no column change, no backfill, no trigger).
--   inventory_category / _location / _vendor — masters (name_key unique, is_active).
--   inventory_item — a consumable counted in whole units (count-only, O16); soft delete.
--   inventory_stock — on-hand per (item, location), CHECK quantity >= 0 (the database refuses negative stock).
--   inventory_movement — append-only ledger: sign fixed by kind, balance_after >= 0, corrections by REVERSAL
--     (reverses_id unique: a movement is reversed at most once), transfers paired by transfer_group_id.
--   asset / asset_event / asset_maintenance — individually tagged assets, their history and upkeep.
--   asset_disposal — maker-checker (O18): CHECK decided_by <> proposed_by; one live (PROPOSED / APPROVED) per asset.
-- Locks: each new foreign key takes SHARE ROW EXCLUSIVE on employee and "user" until COMMIT (writes there wait briefly;
-- the new tables are empty, so validation is instant). lock_timeout 5 s: fails cleanly instead of queuing.
-- Review status: AWAITING OWNER SQL APPROVAL. Apply development first, then Test; never Production without separate approval.
--
-- Rollback (comment only — development/Test; all tables are new):
--   DROP TABLE "asset_disposal", "asset_maintenance", "asset_event", "asset", "inventory_movement", "inventory_stock",
--     "inventory_item", "inventory_vendor", "inventory_location", "inventory_category";
--   DROP TYPE "AssetDisposalStatus", "AssetDisposalMethod", "AssetMaintenanceStatus", "AssetMaintenanceKind",
--     "AssetEventKind", "AssetStatus", "InventoryMovementKind", "InventoryLocationKind", "InventoryCategoryKind";
--   DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20261215000100_phase7d_inventory';

-- All-or-nothing: any failure leaves the database exactly as it was.
BEGIN;
-- Fail after 5 s instead of waiting behind (and blocking everyone behind) another transaction's lock.
SET LOCAL lock_timeout = '5s';

-- CreateEnum
CREATE TYPE "InventoryCategoryKind" AS ENUM ('CONSUMABLE', 'ASSET');

-- CreateEnum
CREATE TYPE "InventoryLocationKind" AS ENUM ('STORE', 'ROOM', 'LAB', 'OFFICE', 'OTHER');

-- CreateEnum
CREATE TYPE "InventoryMovementKind" AS ENUM ('RECEIPT', 'ISSUE', 'TRANSFER_OUT', 'TRANSFER_IN', 'ADJUSTMENT', 'WRITE_OFF', 'REVERSAL');

-- CreateEnum
CREATE TYPE "AssetStatus" AS ENUM ('IN_STORE', 'IN_USE', 'UNDER_REPAIR', 'LOST', 'DISPOSED');

-- CreateEnum
CREATE TYPE "AssetEventKind" AS ENUM ('CREATED', 'MOVED', 'CUSTODIAN', 'STATUS');

-- CreateEnum
CREATE TYPE "AssetMaintenanceKind" AS ENUM ('REPAIR', 'SERVICE', 'AMC', 'INSPECTION');

-- CreateEnum
CREATE TYPE "AssetMaintenanceStatus" AS ENUM ('OPEN', 'CLOSED');

-- CreateEnum
CREATE TYPE "AssetDisposalMethod" AS ENUM ('SOLD', 'SCRAPPED', 'DONATED', 'LOST', 'RETURNED');

-- CreateEnum
CREATE TYPE "AssetDisposalStatus" AS ENUM ('PROPOSED', 'APPROVED', 'REJECTED');

-- CreateTable
CREATE TABLE "inventory_category" (
    "id" TEXT NOT NULL,
    "name" VARCHAR(80) NOT NULL,
    "name_key" VARCHAR(80) NOT NULL,
    "kind" "InventoryCategoryKind" NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "inventory_category_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "inventory_location" (
    "id" TEXT NOT NULL,
    "name" VARCHAR(80) NOT NULL,
    "name_key" VARCHAR(80) NOT NULL,
    "kind" "InventoryLocationKind" NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "inventory_location_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "inventory_vendor" (
    "id" TEXT NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "name_key" VARCHAR(120) NOT NULL,
    "phone" VARCHAR(15),
    "gstin" VARCHAR(15),
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "inventory_vendor_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "inventory_item" (
    "id" TEXT NOT NULL,
    "category_id" TEXT NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "name_key" VARCHAR(120) NOT NULL,
    "unit" VARCHAR(12) NOT NULL,
    "reorder_level" INTEGER,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "deleted_at" TIMESTAMPTZ(3),

    CONSTRAINT "inventory_item_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "inventory_stock" (
    "item_id" TEXT NOT NULL,
    "location_id" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL DEFAULT 0,
    "version" INTEGER NOT NULL DEFAULT 1,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "inventory_stock_pkey" PRIMARY KEY ("item_id","location_id")
);

-- CreateTable
CREATE TABLE "inventory_movement" (
    "id" TEXT NOT NULL,
    "item_id" TEXT NOT NULL,
    "location_id" TEXT NOT NULL,
    "kind" "InventoryMovementKind" NOT NULL,
    "quantity" INTEGER NOT NULL,
    "balance_after" INTEGER NOT NULL,
    "unit_cost" DECIMAL(12,2),
    "vendor_id" TEXT,
    "issued_to_employee_id" TEXT,
    "issued_to_text" VARCHAR(80),
    "reference" VARCHAR(40),
    "reason" VARCHAR(300),
    "reverses_id" TEXT,
    "transfer_group_id" TEXT,
    "occurred_on" DATE NOT NULL,
    "actor_id" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "inventory_movement_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "asset" (
    "id" TEXT NOT NULL,
    "asset_tag" VARCHAR(30) NOT NULL,
    "category_id" TEXT NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "make_model" VARCHAR(120),
    "serial_no" VARCHAR(60),
    "purchased_on" DATE,
    "purchase_cost" DECIMAL(12,2),
    "vendor_id" TEXT,
    "warranty_until" DATE,
    "location_id" TEXT NOT NULL,
    "custodian_employee_id" TEXT,
    "status" "AssetStatus" NOT NULL DEFAULT 'IN_STORE',
    "condition" VARCHAR(40),
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "deleted_at" TIMESTAMPTZ(3),

    CONSTRAINT "asset_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "asset_event" (
    "id" TEXT NOT NULL,
    "asset_id" TEXT NOT NULL,
    "kind" "AssetEventKind" NOT NULL,
    "from_location_id" TEXT,
    "to_location_id" TEXT,
    "from_custodian_id" TEXT,
    "to_custodian_id" TEXT,
    "from_status" "AssetStatus",
    "to_status" "AssetStatus",
    "occurred_on" DATE NOT NULL,
    "actor_id" TEXT,
    "note" VARCHAR(200),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "asset_event_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "asset_maintenance" (
    "id" TEXT NOT NULL,
    "asset_id" TEXT NOT NULL,
    "kind" "AssetMaintenanceKind" NOT NULL,
    "opened_on" DATE NOT NULL,
    "closed_on" DATE,
    "vendor_id" TEXT,
    "cost" DECIMAL(12,2),
    "description" VARCHAR(500) NOT NULL,
    "next_due_on" DATE,
    "status" "AssetMaintenanceStatus" NOT NULL DEFAULT 'OPEN',
    "actor_id" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "asset_maintenance_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "asset_disposal" (
    "id" TEXT NOT NULL,
    "asset_id" TEXT NOT NULL,
    "method" "AssetDisposalMethod" NOT NULL,
    "reason" VARCHAR(300) NOT NULL,
    "amount_recovered" DECIMAL(12,2),
    "status" "AssetDisposalStatus" NOT NULL DEFAULT 'PROPOSED',
    "proposed_by_id" TEXT,
    "proposed_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decided_by_id" TEXT,
    "decided_at" TIMESTAMPTZ(3),
    "decision_note" VARCHAR(300),
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "asset_disposal_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "inventory_category_name_key_key" ON "inventory_category"("name_key");

-- CreateIndex
CREATE UNIQUE INDEX "inventory_location_name_key_key" ON "inventory_location"("name_key");

-- CreateIndex
CREATE UNIQUE INDEX "inventory_vendor_name_key_key" ON "inventory_vendor"("name_key");

-- CreateIndex
CREATE UNIQUE INDEX "inventory_item_name_key_key" ON "inventory_item"("name_key");

-- CreateIndex
CREATE INDEX "inventory_item_category_id_idx" ON "inventory_item"("category_id");

-- CreateIndex
CREATE INDEX "inventory_stock_location_id_idx" ON "inventory_stock"("location_id");

-- CreateIndex
CREATE UNIQUE INDEX "inventory_movement_reverses_id_key" ON "inventory_movement"("reverses_id");

-- CreateIndex
CREATE INDEX "inventory_movement_item_id_created_at_idx" ON "inventory_movement"("item_id", "created_at");

-- CreateIndex
CREATE INDEX "inventory_movement_occurred_on_idx" ON "inventory_movement"("occurred_on");

-- CreateIndex
CREATE INDEX "inventory_movement_transfer_group_id_idx" ON "inventory_movement"("transfer_group_id");

-- CreateIndex
CREATE UNIQUE INDEX "asset_asset_tag_key" ON "asset"("asset_tag");

-- CreateIndex
CREATE INDEX "asset_status_idx" ON "asset"("status");

-- CreateIndex
CREATE INDEX "asset_location_id_idx" ON "asset"("location_id");

-- CreateIndex
CREATE INDEX "asset_event_asset_id_created_at_idx" ON "asset_event"("asset_id", "created_at");

-- CreateIndex
CREATE INDEX "asset_maintenance_asset_id_idx" ON "asset_maintenance"("asset_id");

-- CreateIndex
CREATE INDEX "asset_maintenance_next_due_idx" ON "asset_maintenance"("next_due_on") WHERE (next_due_on IS NOT NULL);

-- CreateIndex
CREATE UNIQUE INDEX "asset_disposal_live_key" ON "asset_disposal"("asset_id") WHERE (status IN ('PROPOSED', 'APPROVED'));

-- AddForeignKey
ALTER TABLE "inventory_item" ADD CONSTRAINT "inventory_item_category_id_fkey" FOREIGN KEY ("category_id") REFERENCES "inventory_category"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inventory_stock" ADD CONSTRAINT "inventory_stock_item_id_fkey" FOREIGN KEY ("item_id") REFERENCES "inventory_item"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inventory_stock" ADD CONSTRAINT "inventory_stock_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "inventory_location"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inventory_movement" ADD CONSTRAINT "inventory_movement_item_id_fkey" FOREIGN KEY ("item_id") REFERENCES "inventory_item"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inventory_movement" ADD CONSTRAINT "inventory_movement_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "inventory_location"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inventory_movement" ADD CONSTRAINT "inventory_movement_vendor_id_fkey" FOREIGN KEY ("vendor_id") REFERENCES "inventory_vendor"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inventory_movement" ADD CONSTRAINT "inventory_movement_issued_to_employee_id_fkey" FOREIGN KEY ("issued_to_employee_id") REFERENCES "employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inventory_movement" ADD CONSTRAINT "inventory_movement_reverses_id_fkey" FOREIGN KEY ("reverses_id") REFERENCES "inventory_movement"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inventory_movement" ADD CONSTRAINT "inventory_movement_actor_id_fkey" FOREIGN KEY ("actor_id") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "asset" ADD CONSTRAINT "asset_category_id_fkey" FOREIGN KEY ("category_id") REFERENCES "inventory_category"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "asset" ADD CONSTRAINT "asset_vendor_id_fkey" FOREIGN KEY ("vendor_id") REFERENCES "inventory_vendor"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "asset" ADD CONSTRAINT "asset_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "inventory_location"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "asset" ADD CONSTRAINT "asset_custodian_employee_id_fkey" FOREIGN KEY ("custodian_employee_id") REFERENCES "employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "asset_event" ADD CONSTRAINT "asset_event_asset_id_fkey" FOREIGN KEY ("asset_id") REFERENCES "asset"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "asset_event" ADD CONSTRAINT "asset_event_from_location_id_fkey" FOREIGN KEY ("from_location_id") REFERENCES "inventory_location"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "asset_event" ADD CONSTRAINT "asset_event_to_location_id_fkey" FOREIGN KEY ("to_location_id") REFERENCES "inventory_location"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "asset_event" ADD CONSTRAINT "asset_event_from_custodian_id_fkey" FOREIGN KEY ("from_custodian_id") REFERENCES "employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "asset_event" ADD CONSTRAINT "asset_event_to_custodian_id_fkey" FOREIGN KEY ("to_custodian_id") REFERENCES "employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "asset_event" ADD CONSTRAINT "asset_event_actor_id_fkey" FOREIGN KEY ("actor_id") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "asset_maintenance" ADD CONSTRAINT "asset_maintenance_asset_id_fkey" FOREIGN KEY ("asset_id") REFERENCES "asset"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "asset_maintenance" ADD CONSTRAINT "asset_maintenance_vendor_id_fkey" FOREIGN KEY ("vendor_id") REFERENCES "inventory_vendor"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "asset_maintenance" ADD CONSTRAINT "asset_maintenance_actor_id_fkey" FOREIGN KEY ("actor_id") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "asset_disposal" ADD CONSTRAINT "asset_disposal_asset_id_fkey" FOREIGN KEY ("asset_id") REFERENCES "asset"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "asset_disposal" ADD CONSTRAINT "asset_disposal_proposed_by_id_fkey" FOREIGN KEY ("proposed_by_id") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "asset_disposal" ADD CONSTRAINT "asset_disposal_decided_by_id_fkey" FOREIGN KEY ("decided_by_id") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Hand-written CHECKs.
ALTER TABLE "inventory_category" ADD CONSTRAINT "inventory_category_name" CHECK (btrim("name") <> '' AND btrim("name_key") <> '');
ALTER TABLE "inventory_location" ADD CONSTRAINT "inventory_location_name" CHECK (btrim("name") <> '' AND btrim("name_key") <> '');
ALTER TABLE "inventory_vendor" ADD CONSTRAINT "inventory_vendor_name" CHECK (btrim("name") <> '' AND btrim("name_key") <> '');
ALTER TABLE "inventory_item"
  ADD CONSTRAINT "inventory_item_fields" CHECK (btrim("name") <> '' AND btrim("unit") <> '' AND ("reorder_level" IS NULL OR "reorder_level" >= 0));
ALTER TABLE "inventory_stock"
  ADD CONSTRAINT "inventory_stock_non_negative" CHECK ("quantity" >= 0 AND "version" >= 1);
ALTER TABLE "inventory_movement"
  ADD CONSTRAINT "inventory_movement_quantity" CHECK ("quantity" <> 0 AND "balance_after" >= 0),
  -- Sign by kind; ADJUSTMENT and REVERSAL may go either way.
  ADD CONSTRAINT "inventory_movement_sign" CHECK (
    ("kind" NOT IN ('RECEIPT', 'TRANSFER_IN') OR "quantity" > 0) AND ("kind" NOT IN ('ISSUE', 'TRANSFER_OUT', 'WRITE_OFF') OR "quantity" < 0)),
  ADD CONSTRAINT "inventory_movement_cost" CHECK (("unit_cost" IS NULL OR ("kind" = 'RECEIPT' AND "unit_cost" >= 0)) AND ("vendor_id" IS NULL OR "kind" = 'RECEIPT')),
  ADD CONSTRAINT "inventory_movement_issued_to" CHECK (("issued_to_employee_id" IS NULL AND "issued_to_text" IS NULL) OR "kind" = 'ISSUE'),
  ADD CONSTRAINT "inventory_movement_reason" CHECK ("kind" NOT IN ('ADJUSTMENT', 'WRITE_OFF', 'REVERSAL') OR ("reason" IS NOT NULL AND btrim("reason") <> '')),
  ADD CONSTRAINT "inventory_movement_reversal" CHECK (("kind" = 'REVERSAL') = ("reverses_id" IS NOT NULL) AND ("reverses_id" IS NULL OR "reverses_id" <> "id")),
  ADD CONSTRAINT "inventory_movement_transfer" CHECK (("kind" IN ('TRANSFER_OUT', 'TRANSFER_IN')) = ("transfer_group_id" IS NOT NULL));
ALTER TABLE "asset"
  ADD CONSTRAINT "asset_fields" CHECK (btrim("asset_tag") <> '' AND btrim("name") <> '' AND ("purchase_cost" IS NULL OR "purchase_cost" >= 0) AND "version" >= 1);
ALTER TABLE "asset_maintenance"
  ADD CONSTRAINT "asset_maintenance_fields" CHECK (btrim("description") <> '' AND ("cost" IS NULL OR "cost" >= 0) AND "version" >= 1),
  ADD CONSTRAINT "asset_maintenance_closed" CHECK (("status" = 'CLOSED') = ("closed_on" IS NOT NULL) AND ("closed_on" IS NULL OR "closed_on" >= "opened_on"));
ALTER TABLE "asset_disposal"
  ADD CONSTRAINT "asset_disposal_fields" CHECK (btrim("reason") <> '' AND ("amount_recovered" IS NULL OR "amount_recovered" >= 0) AND "version" >= 1),
  -- Decided fields are present exactly when the proposal is decided.
  ADD CONSTRAINT "asset_disposal_decided" CHECK (("status" = 'PROPOSED') = ("decided_at" IS NULL)),
  -- O18 maker-checker (Super Admin included): the decider is never the proposer.
  ADD CONSTRAINT "asset_disposal_maker_checker" CHECK ("decided_by_id" IS NULL OR "proposed_by_id" IS NULL OR "decided_by_id" <> "proposed_by_id");

COMMIT;
