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
