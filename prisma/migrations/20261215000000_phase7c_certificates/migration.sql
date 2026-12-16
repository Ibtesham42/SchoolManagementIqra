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
