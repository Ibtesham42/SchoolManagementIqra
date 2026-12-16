# Migration review — Phase 7C certificates and Phase 7D inventory

Status: **AWAITING OWNER SQL APPROVAL. Not applied to Development, Test or Production.** Both files were generated
offline (`prisma migrate diff --from-schema <previous schema> --to-schema prisma/schema.prisma --script`, dummy URL, no
database contacted), then hand-edited (single transaction, `lock_timeout`, CHECK constraints). Apply order: after the
two Phase 7B migrations (`20261210000000_phase7b_library_charge_source`, `20261210000100_phase7b_library`).

| Migration | Lines | SHA-256 |
|---|---|---|
| `20261215000000_phase7c_certificates` | 113 | `a29b59dccfb3373d9b5c08fd79fd310440da4704e36cc186bf7445c6445301d4` |
| `20261215000100_phase7d_inventory` | 384 | `d75ad9064b872637a7d6beb360133416f9db106b87fa642e739dbf07c55cdc8d` |

Verify before applying: `sha256sum prisma/migrations/20261215000000_phase7c_certificates/migration.sql prisma/migrations/20261215000100_phase7d_inventory/migration.sql`.

## Summary of both

| | 7C certificates | 7D inventory |
|---|---|---|
| New enums | 3 (`CertificateType`, `CertificateCopyKind`, `CertificateStatus`) | 9 (`InventoryCategoryKind`, `InventoryLocationKind`, `InventoryMovementKind`, `AssetStatus`, `AssetEventKind`, `AssetMaintenanceKind`, `AssetMaintenanceStatus`, `AssetDisposalMethod`, `AssetDisposalStatus`) |
| New tables | 1 (`certificate`) | 10 (`inventory_category`, `inventory_location`, `inventory_vendor`, `inventory_item`, `inventory_stock`, `inventory_movement`, `asset`, `asset_event`, `asset_maintenance`, `asset_disposal`) |
| Existing tables changed | **None** (no column added, altered or dropped) | **None** |
| New FKs pointing at existing tables | `student_enrollment` (student_id, academic_session_id) RESTRICT; `generated_document` RESTRICT; `"user"` ×3 SET NULL | `employee` ×4 RESTRICT (issued-to, custodian, event from/to); `"user"` ×5 SET NULL |
| Triggers / functions | **None** | **None** |
| Data written / backfilled | **None** | **None** |
| Partial uniques | serial per type among originals; one live original TC per student | one live disposal per asset; partial index on maintenance next-due |

## 7C — `certificate` table

**Columns:** id, type, copy_kind (default ORIGINAL), duplicate_of_id (self FK RESTRICT), student_id + academic_session_id
(composite FK → student_enrollment RESTRICT), serial_no varchar(40), status (default DRAFT), fields jsonb (default `{}`),
snapshot jsonb, document_id (unique, FK → generated_document RESTRICT), prepared_by_id / issued_by_id / cancelled_by_id
(FK → user SET NULL), prepared_at, issued_at, cancelled_at, cancel_reason varchar(300), clearance_ack, print_count
(default 0), version (default 1), deleted_at, created_at, updated_at.

**Indexes:** `certificate_pkey`; `certificate_document_id_key` (unique); `certificate_type_issued_at_idx`;
`certificate_student_id_idx`; `certificate_original_serial_key` (unique (type, serial_no) WHERE copy_kind = 'ORIGINAL'
AND serial_no IS NOT NULL); `certificate_live_tc_key` (unique (student_id) WHERE type = 'TRANSFER' AND copy_kind =
'ORIGINAL' AND status <> 'CANCELLED' AND deleted_at IS NULL).

**CHECK constraints:**
- `certificate_serial` — a serial exactly when not DRAFT; never blank.
- `certificate_issued` — ISSUED ⇒ snapshot, document and issued_at present.
- `certificate_cancelled` — CANCELLED ⇔ reason (not blank) and cancelled_at present.
- `certificate_duplicate` — DUPLICATE ⇔ duplicate_of_id, never pointing at itself.
- `certificate_tc_maker_checker` — an original TC's issuer ≠ its preparer (O20; Super Admin included).
- `certificate_clearance` — clearance_ack only on TCs; required on an issued original TC.
- `certificate_json` — fields / snapshot are JSON objects.
- `certificate_counts` — print_count ≥ 0, version ≥ 1.

## 7D — inventory and asset tables

**Indexes:** unique `name_key` on category / location / vendor / item; `inventory_item_category_id_idx`;
`inventory_stock` PK (item_id, location_id) + `inventory_stock_location_id_idx`; `inventory_movement_reverses_id_key`
(unique — a movement is reversed at most once), `(item_id, created_at)`, `(occurred_on)`, `(transfer_group_id)`;
`asset_asset_tag_key` (unique), `asset_status_idx`, `asset_location_id_idx`; `asset_event (asset_id, created_at)`;
`asset_maintenance_asset_id_idx`, `asset_maintenance_next_due_idx` (partial, next_due_on IS NOT NULL);
`asset_disposal_live_key` (unique (asset_id) WHERE status IN ('PROPOSED','APPROVED')).

**CHECK constraints:**
- masters: name / name_key not blank.
- `inventory_item_fields` — name, unit not blank; reorder_level ≥ 0.
- `inventory_stock_non_negative` — **quantity ≥ 0** (the database refuses negative stock), version ≥ 1.
- `inventory_movement_quantity` — quantity ≠ 0, balance_after ≥ 0.
- `inventory_movement_sign` — RECEIPT / TRANSFER_IN > 0; ISSUE / TRANSFER_OUT / WRITE_OFF < 0 (ADJUSTMENT, REVERSAL either way).
- `inventory_movement_cost` — unit_cost and vendor only on RECEIPT; cost ≥ 0.
- `inventory_movement_issued_to` — issued-to fields only on ISSUE.
- `inventory_movement_reason` — reason required for ADJUSTMENT / WRITE_OFF / REVERSAL.
- `inventory_movement_reversal` — REVERSAL ⇔ reverses_id (not itself).
- `inventory_movement_transfer` — TRANSFER_OUT / TRANSFER_IN ⇔ transfer_group_id.
- `asset_fields` — tag, name not blank; purchase_cost ≥ 0.
- `asset_maintenance_fields` / `asset_maintenance_closed` — cost ≥ 0; CLOSED ⇔ closed_on ≥ opened_on.
- `asset_disposal_fields` — reason not blank, amount ≥ 0.
- `asset_disposal_decided` — decided_at present exactly when not PROPOSED.
- `asset_disposal_maker_checker` — **decider ≠ proposer** (O18; Super Admin included).

Append-only (`inventory_movement`, `asset_event`) is enforced by the services (no update / delete path); no trigger
(PHASE_7_PLAN §5 lists none; KI-106: a DB role could still bypass).

## Locks and runtime impact (both)

- Each migration runs in **one transaction** with `SET LOCAL lock_timeout = '5s'`: any lock wait over 5 s aborts the
  whole migration cleanly, leaving the database unchanged.
- Creating a foreign key takes `SHARE ROW EXCLUSIVE` on the referenced existing table until COMMIT: reads continue;
  writes to `student_enrollment`, `generated_document`, `employee`, `"user"` wait for the (sub-second) migration.
  The new tables are empty, so FK and CHECK validation is instant.
- No table rewrite, no long scan of existing data, no index build on existing tables.
- Storage: empty tables and indexes only (a few hundred kB of catalog pages) — negligible against the Neon Free budget.

## Data-impact analysis

- **No existing row is read, changed or deleted.** No backfill. No default changes on existing columns.
- Existing application code does not query the new tables until the new services ship (the code in this branch does);
  applying the migration ahead of a deploy is backward compatible (expand-only).
- Settings JSON keys used later (`idFormats.certBonafide|certCharacter|certTransfer|assetTag`,
  `features.certificates.tcRequiresClearance`) are written only by the app, never by these migrations.
- `generated_document`, `employee`, `user`, `student_enrollment` gain only inbound RESTRICT / SET NULL references; a
  future hard delete of a referenced employee / enrollment / document is refused once certificates / inventory rows point
  at it (intended: those rows are records).

## Rollback considerations (development / Test only)

Rollback is a plain drop because every object is new; **it destroys any certificates / inventory data created after
the migration** — export first if real data exists. Production rollback would need a separate owner-approved plan.

```sql
-- 7D (run first if both are applied)
BEGIN;
DROP TABLE "asset_disposal", "asset_maintenance", "asset_event", "asset", "inventory_movement", "inventory_stock",
  "inventory_item", "inventory_vendor", "inventory_location", "inventory_category";
DROP TYPE "AssetDisposalStatus", "AssetDisposalMethod", "AssetMaintenanceStatus", "AssetMaintenanceKind",
  "AssetEventKind", "AssetStatus", "InventoryMovementKind", "InventoryLocationKind", "InventoryCategoryKind";
DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20261215000100_phase7d_inventory';
COMMIT;
-- 7C
BEGIN;
DROP TABLE "certificate";
DROP TYPE "CertificateStatus", "CertificateCopyKind", "CertificateType";
DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20261215000000_phase7c_certificates';
COMMIT;
```

Rolled-back certificate PDFs remain as private `stored_file` / `generated_document` rows (they are not dropped);
sequence counters `cert_*` / `asset_tag*` stay (counters never go down, so no number is reused).

## Verification after applying (read-only queries the agent will run)

- `_prisma_migrations` rows present with `finished_at` set and the checksums Prisma computes from these files.
- `information_schema.tables` lists the 1 + 10 tables; `pg_indexes` lists the partial uniques with the predicates above;
  `pg_constraint` lists every CHECK named above; `pg_trigger` shows no new triggers on these tables.

## Full SQL — `20261215000000_phase7c_certificates/migration.sql`

```sql
-- Phase 7C-M1: certificates (PHASE_7_PLAN.md §2.3, §5 migration G; O20–O26; ADR-050 / ADR-051). Generated offline by
-- `prisma migrate diff --from-schema <previous schema> --to-schema prisma/schema.prisma --script` (no database touched),
-- then hand-edited: one transaction, lock_timeout, CHECKs.
-- Expand-only: three enums, one new table, its indexes, foreign keys and CHECKs. Existing tables: only NEW foreign keys
-- pointing at student_enrollment, generated_document and "user" (no column change, no backfill, no trigger).
--   certificate — a bonafide / character / transfer certificate of one enrollment (student + session).
--     Lifecycle (service-enforced, shape CHECKed here): DRAFT (no serial) → ISSUING (serial taken in transaction 1) →
--     ISSUED (snapshot + stored PDF + issuer) → CANCELLED (reason; keeps its number). DRAFT is hard-deleted if discarded.
--     A DUPLICATE is a new row with the SAME serial and duplicate_of_id (not unique among duplicates).
--   Partial uniques: (type, serial_no) among ORIGINALs with a serial — numbers are never reused; (student_id) for a live
--     original TRANSFER — one live TC per student (O23).
--   CHECK certificate_tc_maker_checker: an ORIGINAL TC's issuer ≠ its preparer (O20; Super Admin included).
-- Locks: each new foreign key takes SHARE ROW EXCLUSIVE on student_enrollment, generated_document and "user" until COMMIT
-- (writes there wait briefly; the new table is empty, so validation is instant). lock_timeout 5 s: fails cleanly instead
-- of queuing behind another transaction.
-- Review status: AWAITING OWNER SQL APPROVAL. Apply development first, then Test; never Production without separate approval.
--
-- Rollback (comment only — development/Test; the table is new, so nothing else is lost):
--   DROP TABLE "certificate";
--   DROP TYPE "CertificateStatus", "CertificateCopyKind", "CertificateType";
--   DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20261215000000_phase7c_certificates';

-- All-or-nothing: any failure leaves the database exactly as it was.
BEGIN;
-- Fail after 5 s instead of waiting behind (and blocking everyone behind) another transaction's lock.
SET LOCAL lock_timeout = '5s';

-- CreateEnum
CREATE TYPE "CertificateType" AS ENUM ('BONAFIDE', 'CHARACTER', 'TRANSFER');

-- CreateEnum
CREATE TYPE "CertificateCopyKind" AS ENUM ('ORIGINAL', 'DUPLICATE');

-- CreateEnum
CREATE TYPE "CertificateStatus" AS ENUM ('DRAFT', 'ISSUING', 'ISSUED', 'CANCELLED');

-- CreateTable
CREATE TABLE "certificate" (
    "id" TEXT NOT NULL,
    "type" "CertificateType" NOT NULL,
    "copy_kind" "CertificateCopyKind" NOT NULL DEFAULT 'ORIGINAL',
    "duplicate_of_id" TEXT,
    "student_id" TEXT NOT NULL,
    "academic_session_id" TEXT NOT NULL,
    "serial_no" VARCHAR(40),
    "status" "CertificateStatus" NOT NULL DEFAULT 'DRAFT',
    "fields" JSONB NOT NULL DEFAULT '{}',
    "snapshot" JSONB,
    "document_id" TEXT,
    "prepared_by_id" TEXT,
    "prepared_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "issued_by_id" TEXT,
    "issued_at" TIMESTAMPTZ(3),
    "cancelled_by_id" TEXT,
    "cancelled_at" TIMESTAMPTZ(3),
    "cancel_reason" VARCHAR(300),
    "clearance_ack" BOOLEAN,
    "print_count" INTEGER NOT NULL DEFAULT 0,
    "version" INTEGER NOT NULL DEFAULT 1,
    "deleted_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "certificate_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "certificate_document_id_key" ON "certificate"("document_id");

-- CreateIndex
CREATE INDEX "certificate_type_issued_at_idx" ON "certificate"("type", "issued_at");

-- CreateIndex
CREATE INDEX "certificate_student_id_idx" ON "certificate"("student_id");

-- CreateIndex
CREATE UNIQUE INDEX "certificate_original_serial_key" ON "certificate"("type", "serial_no") WHERE (copy_kind = 'ORIGINAL' AND serial_no IS NOT NULL);

-- CreateIndex
CREATE UNIQUE INDEX "certificate_live_tc_key" ON "certificate"("student_id") WHERE (type = 'TRANSFER' AND copy_kind = 'ORIGINAL' AND status <> 'CANCELLED' AND deleted_at IS NULL);

-- AddForeignKey
ALTER TABLE "certificate" ADD CONSTRAINT "certificate_student_id_academic_session_id_fkey" FOREIGN KEY ("student_id", "academic_session_id") REFERENCES "student_enrollment"("student_id", "academic_session_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "certificate" ADD CONSTRAINT "certificate_duplicate_of_id_fkey" FOREIGN KEY ("duplicate_of_id") REFERENCES "certificate"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "certificate" ADD CONSTRAINT "certificate_document_id_fkey" FOREIGN KEY ("document_id") REFERENCES "generated_document"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "certificate" ADD CONSTRAINT "certificate_prepared_by_id_fkey" FOREIGN KEY ("prepared_by_id") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "certificate" ADD CONSTRAINT "certificate_issued_by_id_fkey" FOREIGN KEY ("issued_by_id") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "certificate" ADD CONSTRAINT "certificate_cancelled_by_id_fkey" FOREIGN KEY ("cancelled_by_id") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Hand-written CHECKs (shape of each lifecycle state; transitions are service-enforced).
ALTER TABLE "certificate"
  ADD CONSTRAINT "certificate_serial" CHECK (("status" = 'DRAFT') = ("serial_no" IS NULL) AND ("serial_no" IS NULL OR btrim("serial_no") <> '')),
  ADD CONSTRAINT "certificate_issued" CHECK ("status" <> 'ISSUED' OR ("snapshot" IS NOT NULL AND "document_id" IS NOT NULL AND "issued_at" IS NOT NULL)),
  ADD CONSTRAINT "certificate_cancelled" CHECK (("status" = 'CANCELLED') = ("cancel_reason" IS NOT NULL) AND ("status" <> 'CANCELLED' OR "cancelled_at" IS NOT NULL)
    AND ("cancel_reason" IS NULL OR btrim("cancel_reason") <> '')),
  ADD CONSTRAINT "certificate_duplicate" CHECK (("copy_kind" = 'DUPLICATE') = ("duplicate_of_id" IS NOT NULL) AND ("duplicate_of_id" IS NULL OR "duplicate_of_id" <> "id")),
  ADD CONSTRAINT "certificate_tc_maker_checker" CHECK ("type" <> 'TRANSFER' OR "copy_kind" <> 'ORIGINAL' OR "issued_by_id" IS NULL OR "prepared_by_id" IS NULL OR "issued_by_id" <> "prepared_by_id"),
  ADD CONSTRAINT "certificate_clearance" CHECK (("type" = 'TRANSFER' OR "clearance_ack" IS NULL)
    AND ("type" <> 'TRANSFER' OR "copy_kind" <> 'ORIGINAL' OR "status" <> 'ISSUED' OR "clearance_ack" IS NOT NULL)),
  ADD CONSTRAINT "certificate_json" CHECK (jsonb_typeof("fields") = 'object' AND ("snapshot" IS NULL OR jsonb_typeof("snapshot") = 'object')),
  ADD CONSTRAINT "certificate_counts" CHECK ("print_count" >= 0 AND "version" >= 1);

COMMIT;
```

## Full SQL — `20261215000100_phase7d_inventory/migration.sql`

```sql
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
```


## Addendum — Phase 7E migration I (`20261215000200_phase7e_records_events`)

- SHA-256 `adf9cfa39d6d260738cdf42ef052aea8d2abfee5ca6e89fc82661972e1866ae1`, 155 lines. Awaiting owner SQL approval; apply after 7C and 7D.
- Expand-only: 4 enums, 3 new tables (`school_document`, `school_event`, `event_duty`), new FKs to `stored_file`, `academic_session`, `employee` only. No triggers, no existing row touched. Rollback in the file header.
- Deviation: the plan named it `20261204000000_…`; renamed so it sorts after 7C / 7D.

```sql
-- Phase 7E-M1: school documents register and internal events (PHASE_7_PLAN.md §5 migration I; O27, O28; ADR-057).
-- Named 20261215000200 (the plan's 20261204 placeholder would sort before 7C / 7D). Generated offline by
-- `prisma migrate diff --from-schema <previous schema> --to-schema prisma/schema.prisma --script` (no database touched),
-- then hand-edited: one transaction, lock_timeout, CHECKs.
-- Expand-only: four enums and three new tables with their indexes, foreign keys and CHECKs. Existing tables: only NEW
-- foreign keys pointing at stored_file, academic_session and employee (no column change, no backfill, no trigger).
--   school_document — institutional records (affiliation, NOC, safety, insurance, policies): private file (unique),
--     confidential flag, supersede chain (supersedes_id unique: a version is superseded at most once), soft delete;
--     partial index on expires_on for CURRENT, live rows (the daily expiry alert).
--   school_event — staff-only internal event (the family-visible academic_event is untouched; no portal read).
--   event_duty — one duty per (event, employee); notified_at set after the after-commit staff notification.
-- Locks: each new foreign key takes SHARE ROW EXCLUSIVE on stored_file, academic_session and employee until COMMIT
-- (writes there wait briefly; the new tables are empty, so validation is instant). lock_timeout 5 s: fails cleanly.
-- Review status: AWAITING OWNER SQL APPROVAL. Apply after 7C and 7D; development first, then Test; never Production
-- without separate approval.
--
-- Rollback (comment only — development/Test; all tables are new):
--   DROP TABLE "event_duty", "school_event", "school_document";
--   DROP TYPE "SchoolEventStatus", "SchoolEventKind", "SchoolDocumentStatus", "SchoolDocumentCategory";
--   DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20261215000200_phase7e_records_events';

-- All-or-nothing: any failure leaves the database exactly as it was.
BEGIN;
-- Fail after 5 s instead of waiting behind (and blocking everyone behind) another transaction's lock.
SET LOCAL lock_timeout = '5s';
-- CreateEnum
CREATE TYPE "SchoolDocumentCategory" AS ENUM ('AFFILIATION', 'RECOGNITION', 'NOC', 'SAFETY', 'INSURANCE', 'REGISTRATION', 'POLICY', 'LEGAL', 'OTHER');

-- CreateEnum
CREATE TYPE "SchoolDocumentStatus" AS ENUM ('CURRENT', 'SUPERSEDED', 'ARCHIVED');

-- CreateEnum
CREATE TYPE "SchoolEventKind" AS ENUM ('MEETING', 'PTM', 'CELEBRATION', 'SPORTS', 'TRIP', 'EXAM_DUTY', 'OTHER');

-- CreateEnum
CREATE TYPE "SchoolEventStatus" AS ENUM ('SCHEDULED', 'CANCELLED');

-- CreateTable
CREATE TABLE "school_document" (
    "id" TEXT NOT NULL,
    "category" "SchoolDocumentCategory" NOT NULL,
    "label" VARCHAR(80),
    "title" VARCHAR(150) NOT NULL,
    "reference_no" VARCHAR(60),
    "authority" VARCHAR(120),
    "issued_on" DATE,
    "valid_from" DATE,
    "expires_on" DATE,
    "confidential" BOOLEAN NOT NULL DEFAULT false,
    "file_id" TEXT NOT NULL,
    "supersedes_id" TEXT,
    "status" "SchoolDocumentStatus" NOT NULL DEFAULT 'CURRENT',
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "deleted_at" TIMESTAMPTZ(3),

    CONSTRAINT "school_document_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "school_event" (
    "id" TEXT NOT NULL,
    "academic_session_id" TEXT NOT NULL,
    "title" VARCHAR(120) NOT NULL,
    "kind" "SchoolEventKind" NOT NULL,
    "starts_on" DATE NOT NULL,
    "ends_on" DATE NOT NULL,
    "start_time" VARCHAR(5),
    "end_time" VARCHAR(5),
    "venue" VARCHAR(120),
    "details" VARCHAR(2000),
    "in_charge_employee_id" TEXT,
    "status" "SchoolEventStatus" NOT NULL DEFAULT 'SCHEDULED',
    "cancelled_reason" VARCHAR(300),
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "school_event_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "event_duty" (
    "event_id" TEXT NOT NULL,
    "employee_id" TEXT NOT NULL,
    "duty" VARCHAR(120) NOT NULL,
    "notified_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "event_duty_pkey" PRIMARY KEY ("event_id","employee_id")
);

-- CreateIndex
CREATE UNIQUE INDEX "school_document_file_id_key" ON "school_document"("file_id");

-- CreateIndex
CREATE UNIQUE INDEX "school_document_supersedes_id_key" ON "school_document"("supersedes_id");

-- CreateIndex
CREATE INDEX "school_document_category_status_idx" ON "school_document"("category", "status");

-- CreateIndex
CREATE INDEX "school_document_expiry_idx" ON "school_document"("expires_on") WHERE (status = 'CURRENT' AND deleted_at IS NULL AND expires_on IS NOT NULL);

-- CreateIndex
CREATE INDEX "school_event_academic_session_id_starts_on_idx" ON "school_event"("academic_session_id", "starts_on");

-- CreateIndex
CREATE INDEX "event_duty_employee_id_idx" ON "event_duty"("employee_id");

-- AddForeignKey
ALTER TABLE "school_document" ADD CONSTRAINT "school_document_file_id_fkey" FOREIGN KEY ("file_id") REFERENCES "stored_file"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "school_document" ADD CONSTRAINT "school_document_supersedes_id_fkey" FOREIGN KEY ("supersedes_id") REFERENCES "school_document"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "school_event" ADD CONSTRAINT "school_event_academic_session_id_fkey" FOREIGN KEY ("academic_session_id") REFERENCES "academic_session"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "school_event" ADD CONSTRAINT "school_event_in_charge_employee_id_fkey" FOREIGN KEY ("in_charge_employee_id") REFERENCES "employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "event_duty" ADD CONSTRAINT "event_duty_event_id_fkey" FOREIGN KEY ("event_id") REFERENCES "school_event"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "event_duty" ADD CONSTRAINT "event_duty_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- CHECKs (not expressible in the Prisma schema).
-- A label only for OTHER, and OTHER always has one; titles never blank.
ALTER TABLE "school_document" ADD CONSTRAINT "school_document_label"
  CHECK ((category = 'OTHER') = (label IS NOT NULL) AND length(btrim(title)) > 0);
-- Expiry never before the start of validity (or the issue date when no start is given).
ALTER TABLE "school_document" ADD CONSTRAINT "school_document_dates"
  CHECK (expires_on IS NULL OR expires_on >= COALESCE(valid_from, issued_on, expires_on));
-- A document never supersedes itself.
ALTER TABLE "school_document" ADD CONSTRAINT "school_document_not_self"
  CHECK (supersedes_id IS NULL OR supersedes_id <> id);
-- Dates in order; times HH:MM (24 h); a one-day event with both times ends after it starts.
ALTER TABLE "school_event" ADD CONSTRAINT "school_event_dates"
  CHECK (ends_on >= starts_on AND length(btrim(title)) > 0);
ALTER TABLE "school_event" ADD CONSTRAINT "school_event_times"
  CHECK ((start_time IS NULL OR start_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$')
     AND (end_time IS NULL OR end_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$')
     AND (start_time IS NULL OR end_time IS NULL OR ends_on > starts_on OR end_time > start_time));
-- A cancelled event always says why; a scheduled one has no reason.
ALTER TABLE "school_event" ADD CONSTRAINT "school_event_cancelled"
  CHECK ((status = 'CANCELLED') = (cancelled_reason IS NOT NULL));
ALTER TABLE "event_duty" ADD CONSTRAINT "event_duty_text"
  CHECK (length(btrim(duty)) > 0);

COMMIT;
```

## Addendum — Phase 7F student import window (`20261215000300_phase7f_student_import_window`)

**Owner decision 2026-12-15:** build the time-limited Super Admin switch for the student-import exception. **Status: AWAITING OWNER SQL APPROVAL — not applied anywhere.**

| | |
|---|---|
| File | `prisma/migrations/20261215000300_phase7f_student_import_window/migration.sql` (58 lines, LF, UTF-8) |
| SHA-256 | `d662bb5e866aa93bc05261290e4eabb9695fae8aa670091ec17fc1bea055de36` |
| Order | After 7B, 7C, 7D, 7E (`migration-phase7f` guard checks it is the last migration) |
| Generated | Offline: `prisma migrate diff --from-schema <schema before 7F> --to-schema prisma/schema.prisma --script`, then hand-edited (transaction, lock_timeout, CHECKs). No database touched |

**Schema impact.** One new table `student_import_window` (Prisma model `StudentImportWindow`; back-relations `User.importWindowsOpened` / `importWindowsClosed`). No change to any existing table or column; no enum, trigger, function or backfill.

| Column | Type | Notes |
|---|---|---|
| `id` | text PK | app cuid |
| `opened_by_id` | text NOT NULL → `user` RESTRICT | the Super Admin who opened it |
| `reason` | varchar(500) NOT NULL | mandatory, trimmed, 10–500 chars (CHECK) |
| `opened_at` | timestamptz(3) NOT NULL default now | set from the database clock |
| `expires_at` | timestamptz(3) NOT NULL | `opened_at + 30 min` (service); CHECK ≤ 30 min |
| `closed_at` | timestamptz(3) NULL | early close or supersede |
| `closed_by_id` | text NULL → `user` RESTRICT | NULL when an expired window is superseded |
| `created_at` / `updated_at` | timestamptz(3) | project convention |

**Constraints.** `student_import_window_reason_check` (trimmed, 10–500), `_expiry_check` (`expires_at > opened_at AND expires_at <= opened_at + 30 min`), `_closed_check` (`closed_at >= opened_at`), `_closed_by_check` (closer only on a closed row). Foreign keys to `user` ON DELETE RESTRICT (a user who opened or closed a window can't be hard-deleted; users are deactivated, not deleted, in this app).

**Indexes.** `student_import_window_opened_at_idx`, `student_import_window_closed_at_idx` (the open-window lookup is `closed_at IS NULL AND expires_at > now()` over a tiny table). No unique index: one open window at a time is enforced by the service (advisory lock + supersede in the opening transaction); a partial unique index would need `NULLS NOT DISTINCT`, which Prisma's schema can't express (drift).

**Locks while applying.** The two foreign keys take SHARE ROW EXCLUSIVE on `"user"` until COMMIT (logins and user edits wait for milliseconds; the new table is empty). `lock_timeout = 5s` fails cleanly instead of queueing.

**Data impact.** None. The table starts empty, so after applying, every student-import confirm is refused until a Super Admin opens a window — the safe default (two-person admission approval stays the only path).

**Rollback (development / Test).** `DROP TABLE "student_import_window";` and delete the `_prisma_migrations` row. Nothing references the table. After a rollback the import refuses every confirm (the window query fails) — fails closed. Audit entries already written (`student.import_window.open` / `.close`, `student.import` with `windowId`) stay as history.

**Security analysis.**
- *Default deny:* no open window → `confirmStudentImport` throws 403 before any write; expiry is judged by the **database wall clock** (`expires_at > clock_timestamp()`; not `now()`, which is frozen at the start of a transaction), never the app server's.
- *Who opens / closes:* Super Admin only (`ctx.isSuperAdmin`, never a portal account), checked before any database access; reason mandatory (Zod + CHECK). Audited `student.import_window.open` (opener, reason, opened / expiry times, superseded ids) and `.close`.
- *Live authority:* a window counts only while its opener is still an active, non-removed Super Admin without a forced password change (checked at preview and inside the import transaction); a deactivated or demoted opener's window is treated as closed.
- *Two people:* the opener can never be the importer (pure rule `importWindowProblem` + an explicit check in the transaction). The importer still needs `admission.approve` + `student.create` at ALL.
- *Race with close / expiry:* the import takes the window row `FOR SHARE` (a close waits) and re-checks `closed_at IS NULL AND expires_at > clock_timestamp()` just before commit — an import that runs past expiry rolls back entirely.
- *Nothing else relaxed:* the window only replaces the four-eyes step; every row validation, duplicate check, capacity check, digest check, lock order and audit entry is unchanged. Each imported student's `student.create` audit carries `importBatchId`; the `student.import` entry records `batchId`, `windowId`, `windowOpenedById`, `importedById`, `windowReason`, `windowOpenedAt`, `windowExpiresAt`.
- *Residual risk:* two Super Admins (or one Super Admin plus a School Admin) acting together can still import. That is the intended two-person control. Row immutability (opener / reason / times) is enforced by the service only, not by a trigger. A trigger can be added if you want database-level immutability.

### Full SQL — `20261215000300_phase7f_student_import_window/migration.sql`

```sql
-- Phase 7F-M1: time-limited Super Admin window for the go-live student import (owner decision 2026-12-15; ADR-059).
-- Generated offline by `prisma migrate diff --from-schema <previous schema> --to-schema prisma/schema.prisma --script`
-- (no database touched), then hand-edited: one transaction, lock_timeout, CHECKs.
-- Expand-only: ONE new table, student_import_window, with two plain indexes, two foreign keys to "user" and four CHECKs.
-- No existing table or column changes, no backfill, no trigger, no function. Data impact: none (the table starts empty;
-- with no open window every student import is refused, i.e. the two-person admission approval stays the only path).
--   One row per window: opened by a Super Admin with a reason (10–500 characters, trimmed); expires at most 30 minutes
--   after it opened (CHECK — the service always uses exactly 30); closed early by a Super Admin (closed_by_id) or when
--   a newer window supersedes it. Open = closed_at IS NULL AND expires_at > clock_timestamp() (wall clock) and the opener is still an active Super Admin (service). Rows are never deleted (audit anchor;
--   both foreign keys RESTRICT, so a user who opened or closed a window can't be hard-deleted).
-- Locks: each foreign key takes SHARE ROW EXCLUSIVE on "user" until COMMIT (logins / user edits wait briefly; the new
-- table is empty so validation is instant). lock_timeout 5 s: fails cleanly instead of queueing behind long writers.
-- Review status: AWAITING OWNER SQL APPROVAL. Apply after 7B–7E; development first, then Test; never Production
-- without separate approval.
--
-- Rollback (comment only — development/Test; the table is new and nothing else references it):
--   DROP TABLE "student_import_window";
--   DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20261215000300_phase7f_student_import_window';
-- After a rollback the student import refuses every confirm (no window can be found) — the safe direction.

BEGIN;
SET LOCAL lock_timeout = '5s';

-- CreateTable
CREATE TABLE "student_import_window" (
    "id" TEXT NOT NULL,
    "opened_by_id" TEXT NOT NULL,
    "reason" VARCHAR(500) NOT NULL,
    "opened_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "closed_at" TIMESTAMPTZ(3),
    "closed_by_id" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "student_import_window_pkey" PRIMARY KEY ("id"),
    -- A real reason: trimmed, 10–500 characters.
    CONSTRAINT "student_import_window_reason_check" CHECK (reason = btrim(reason) AND char_length(reason) BETWEEN 10 AND 500),
    -- Owner requirement: the exception lasts at most 30 minutes.
    CONSTRAINT "student_import_window_expiry_check" CHECK (expires_at > opened_at AND expires_at <= opened_at + interval '30 minutes'),
    CONSTRAINT "student_import_window_closed_check" CHECK (closed_at IS NULL OR closed_at >= opened_at),
    -- Who closed it is recorded only for a closed window (an automatic supersede leaves it NULL).
    CONSTRAINT "student_import_window_closed_by_check" CHECK (closed_by_id IS NULL OR closed_at IS NOT NULL)
);

-- CreateIndex
CREATE INDEX "student_import_window_opened_at_idx" ON "student_import_window"("opened_at");

-- CreateIndex
CREATE INDEX "student_import_window_closed_at_idx" ON "student_import_window"("closed_at");

-- AddForeignKey
ALTER TABLE "student_import_window" ADD CONSTRAINT "student_import_window_opened_by_id_fkey" FOREIGN KEY ("opened_by_id") REFERENCES "user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "student_import_window" ADD CONSTRAINT "student_import_window_closed_by_id_fkey" FOREIGN KEY ("closed_by_id") REFERENCES "user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

COMMIT;
```
