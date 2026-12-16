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
