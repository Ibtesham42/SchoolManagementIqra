-- Phase 7B-M1 (part 1 of 2): the LIBRARY fee-charge source (PHASE_7_PLAN.md §5 migration F item 12; O12).
-- On its own because PostgreSQL can't USE a new enum value in the transaction that adds it, and part 2 creates a
-- partial unique index whose predicate is source = 'LIBRARY'. Generated offline by `prisma migrate diff` (no database
-- touched). Expand-only: one new enum value; no row changes.
-- Review status: AWAITING OWNER SQL APPROVAL. Apply to development first, then Test; never Production without separate approval.
--
-- Rollback (comment only): PostgreSQL can't drop an enum value. Before any row uses it, recreate the type without it:
--   ALTER TYPE "FeeChargeSource" RENAME TO "FeeChargeSource_old"; CREATE TYPE "FeeChargeSource" AS ENUM ('MANUAL', 'TRANSPORT');
--   ALTER TABLE "student_fee_charge" ALTER COLUMN "source" DROP DEFAULT, ALTER COLUMN "source" TYPE "FeeChargeSource" USING "source"::text::"FeeChargeSource",
--     ALTER COLUMN "source" SET DEFAULT 'MANUAL'; DROP TYPE "FeeChargeSource_old";
--   (partial indexes that name the type must be dropped and re-created around it), then
--   DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20261210000000_phase7b_library_charge_source';

BEGIN;
SET LOCAL lock_timeout = '5s';
-- AlterEnum
ALTER TYPE "FeeChargeSource" ADD VALUE 'LIBRARY';
COMMIT;
