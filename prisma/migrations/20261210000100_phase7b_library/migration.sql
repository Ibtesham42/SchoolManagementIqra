-- Phase 7B-M1 (part 2 of 2): library (PHASE_7_PLAN.md §5 migration F; O11–O15; owner decisions 2026-12-09: L1 categories,
-- L2 borrower blocks, no membership table). Generated offline by `prisma migrate diff --from-schema <previous schema>
-- --to-schema prisma/schema.prisma --script` (no database touched), minus the enum value (part 1), then hand-edited:
-- one transaction, lock_timeout, CHECKs.
-- Expand-only: five enums, six new tables, their indexes, foreign keys, CHECKs and six guard triggers. Existing tables:
-- only NEW foreign keys pointing at student, employee, academic_session and user, plus on student_fee_charge ONE new
-- partial unique index, THREE new row triggers that fire only for rows whose source is (or was) 'LIBRARY' and ONE
-- TRUNCATE trigger that refuses only while LIBRARY rows exist (no column change, no backfill; every existing row has
-- source MANUAL / TRANSPORT, outside all of them).
-- Revision 5 (owner SQL reviews 2026-12-09). library_fine has NO fee_charge_id column: the fine <-> charge link is
-- student_fee_charge.source_ref = library_fine.id with source LIBRARY (as TRANSPORT uses source_ref = allocation id). An
-- invoice cancel soft-deletes the charge (its cancelled invoice line keeps pointing at it) and re-creates it with the
-- same source_ref, so the link can't go stale and every invoiced charge stays identifiable as history.
--   library_category       — L1: school-managed; unique name (case-insensitive key); deactivate, never delete (books RESTRICT).
--   library_book           — a title; required category; ISBN indexed, not unique (editions, reprints); soft delete.
--   library_copy           — a physical copy; unique accession number; status; optional price (replacement charge, O13).
--   library_loan           — a copy lent to a student XOR a staff member, in a session; ONE OPEN LOAN PER COPY
--                            (partial unique); partial indexes for open loans per borrower and by due date.
--   library_fine           — OVERDUE / LOST / DAMAGED, one per kind per loan. Lifecycle (trigger library_fine_guard):
--                            created OPEN; OPEN -> CHARGED (student loan; exactly one live LIBRARY charge);
--                            OPEN -> SETTLED (staff loan; non-empty desk note, O11); OPEN or CHARGED -> WAIVED (no live
--                            LIBRARY charge, and none of its charges on an invoice that is not CANCELLED); WAIVED and
--                            SETTLED are final. A student fine stays CHARGED: paid or not is read from its invoice.
--                            The amount changes only while OPEN with no live charge. Never deleted once it has charges.
--   library_borrower_block — L2: block history; ONE ACTIVE BLOCK PER BORROWER (partial uniques).
--   student_fee_charge     — + partial unique (source_ref) WHERE source = 'LIBRARY' AND deleted_at IS NULL: one live
--                            charge per fine; + triggers library_fee_charge_insert_guard / _update_guard: a charge never
--                            changes to or from LIBRARY; a LIBRARY charge's fine, student and amount never change; a
--                            LIBRARY charge can only be created (or un-deleted) for an OPEN or CHARGED fine on a loan to
--                            the SAME student, for the SAME amount; + trigger library_fee_charge_delete_guard: a LIBRARY
--                            charge is never physically deleted (soft delete only), so its history can't vanish.
--                            Maintenance switch (owner decision 2026-12-09, for test clean-up only; application code
--                            never sets it): SET LOCAL school_erp.allow_library_charge_delete = 'on' in the same
--                            transaction permits ONLY a row-level DELETE of a LIBRARY row, and that DELETE still locks
--                            the fine row. + trigger library_fee_charge_truncate_guard (its own function, which never
--                            reads the switch): TRUNCATE is refused whenever any LIBRARY row exists. library_fine has a
--                            TRUNCATE guard too (row triggers don't fire on TRUNCATE).
-- Concurrency: all guards serialize on the FINE ROW. The charge guards take SELECT ... FOR UPDATE on the fine (held to
-- COMMIT) for every LIBRARY insert, soft delete, un-delete and switched-on physical delete; the fine guard runs on the already-locked, latest version
-- of the fine (BEFORE ROW UPDATE / DELETE) and reads charges with a fresh READ COMMITTED snapshot, so it sees any charge
-- committed by a transaction it waited for. The fine guard refuses status / amount changes and deletes outside READ
-- COMMITTED (under REPEATABLE READ it could not see such a charge). Lock order for services: lockFeeSetup -> fine row ->
-- charge rows (a fine inserted in the same transaction is invisible to others and needs no ordering).
-- Locks taken by this migration: CREATE UNIQUE INDEX on student_fee_charge takes a SHARE lock (writes to that table wait
-- while it builds), CREATE TRIGGER on it and each new foreign key take a SHARE ROW EXCLUSIVE lock on the table concerned
-- (student, employee, academic_session, "user", student_fee_charge): writes to those tables wait until COMMIT. The new
-- tables are empty, so the checks are instant.
-- lock_timeout 5 s: if other work holds one of these tables, the migration fails cleanly instead of queuing.
-- Review status: AWAITING OWNER SQL APPROVAL. Apply after part 1, development first, then Test; never Production without separate approval.
--
-- Rollback (comment only — development/Test; all library tables are new, so nothing else is lost):
--   DROP TRIGGER "library_fee_charge_insert_guard" ON "student_fee_charge";
--   DROP TRIGGER "library_fee_charge_update_guard" ON "student_fee_charge"; DROP FUNCTION "library_fee_charge_guard"();
--   DROP TRIGGER "library_fee_charge_delete_guard" ON "student_fee_charge";
--   DROP TRIGGER "library_fee_charge_truncate_guard" ON "student_fee_charge";
--   DROP FUNCTION "library_fee_charge_no_delete"(), "library_fee_charge_no_truncate"();
--   DROP INDEX "student_fee_charge_library_fine_key";
--   DROP TABLE "library_fine", "library_loan", "library_borrower_block", "library_copy", "library_book", "library_category";
--   DROP FUNCTION "library_fine_guard"(), "library_fine_no_truncate"();   (their triggers go with library_fine)
--   DROP TYPE "LibraryFineStatus", "LibraryFineKind", "LibraryBorrowerKind", "LibraryCopySource", "LibraryCopyStatus";
--   DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20261210000100_phase7b_library';

-- All-or-nothing: any failure leaves the database exactly as it was.
BEGIN;
-- Fail after 5 s instead of waiting behind (and blocking everyone behind) another transaction's lock.
SET LOCAL lock_timeout = '5s';
-- CreateEnum
CREATE TYPE "LibraryCopyStatus" AS ENUM ('AVAILABLE', 'ISSUED', 'LOST', 'DAMAGED', 'WITHDRAWN');

-- CreateEnum
CREATE TYPE "LibraryCopySource" AS ENUM ('PURCHASE', 'DONATION', 'OTHER');

-- CreateEnum
CREATE TYPE "LibraryBorrowerKind" AS ENUM ('STUDENT', 'EMPLOYEE');

-- CreateEnum
CREATE TYPE "LibraryFineKind" AS ENUM ('OVERDUE', 'LOST', 'DAMAGED');

-- CreateEnum
CREATE TYPE "LibraryFineStatus" AS ENUM ('OPEN', 'CHARGED', 'WAIVED', 'SETTLED');

-- CreateTable
CREATE TABLE "library_category" (
    "id" TEXT NOT NULL,
    "name" VARCHAR(80) NOT NULL,
    "name_key" VARCHAR(80) NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "library_category_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "library_book" (
    "id" TEXT NOT NULL,
    "title" VARCHAR(200) NOT NULL,
    "title_key" VARCHAR(200) NOT NULL,
    "authors" VARCHAR(300) NOT NULL,
    "publisher" VARCHAR(120),
    "edition" VARCHAR(40),
    "published_year" SMALLINT,
    "isbn" VARCHAR(13),
    "language" VARCHAR(30),
    "call_no" VARCHAR(30),
    "category_id" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "deleted_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "library_book_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "library_copy" (
    "id" TEXT NOT NULL,
    "book_id" TEXT NOT NULL,
    "accession_no" VARCHAR(20) NOT NULL,
    "status" "LibraryCopyStatus" NOT NULL DEFAULT 'AVAILABLE',
    "acquired_on" DATE,
    "source" "LibraryCopySource" NOT NULL DEFAULT 'PURCHASE',
    "price" DECIMAL(12,2),
    "withdrawn_reason" VARCHAR(200),
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "library_copy_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "library_loan" (
    "id" TEXT NOT NULL,
    "copy_id" TEXT NOT NULL,
    "borrower_kind" "LibraryBorrowerKind" NOT NULL,
    "student_id" TEXT,
    "employee_id" TEXT,
    "academic_session_id" TEXT NOT NULL,
    "issued_on" DATE NOT NULL,
    "due_on" DATE NOT NULL,
    "returned_on" DATE,
    "renewals" SMALLINT NOT NULL DEFAULT 0,
    "issued_by_id" TEXT,
    "returned_by_id" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "library_loan_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "library_fine" (
    "id" TEXT NOT NULL,
    "loan_id" TEXT NOT NULL,
    "kind" "LibraryFineKind" NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "status" "LibraryFineStatus" NOT NULL DEFAULT 'OPEN',
    "waived_by_id" TEXT,
    "waived_at" TIMESTAMPTZ(3),
    "waive_reason" VARCHAR(300),
    "settled_note" VARCHAR(200),
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "library_fine_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "library_borrower_block" (
    "id" TEXT NOT NULL,
    "borrower_kind" "LibraryBorrowerKind" NOT NULL,
    "student_id" TEXT,
    "employee_id" TEXT,
    "reason" VARCHAR(300) NOT NULL,
    "blocked_by_id" TEXT,
    "blocked_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lifted_by_id" TEXT,
    "lifted_at" TIMESTAMPTZ(3),
    "lift_reason" VARCHAR(300),
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "library_borrower_block_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "library_category_name_key_key" ON "library_category"("name_key");

-- CreateIndex
CREATE INDEX "library_book_title_key_idx" ON "library_book"("title_key");

-- CreateIndex
CREATE INDEX "library_book_isbn_idx" ON "library_book"("isbn");

-- CreateIndex
CREATE INDEX "library_book_category_id_idx" ON "library_book"("category_id");

-- CreateIndex
CREATE INDEX "library_copy_book_id_status_idx" ON "library_copy"("book_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "library_copy_accession_no_key" ON "library_copy"("accession_no");

-- CreateIndex
CREATE INDEX "library_loan_open_student_idx" ON "library_loan"("student_id") WHERE (returned_on IS NULL);

-- CreateIndex
CREATE INDEX "library_loan_open_employee_idx" ON "library_loan"("employee_id") WHERE (returned_on IS NULL);

-- CreateIndex
CREATE INDEX "library_loan_open_due_idx" ON "library_loan"("due_on") WHERE (returned_on IS NULL);

-- CreateIndex
CREATE INDEX "library_loan_academic_session_id_issued_on_idx" ON "library_loan"("academic_session_id", "issued_on");

-- CreateIndex
CREATE UNIQUE INDEX "library_loan_open_copy_key" ON "library_loan"("copy_id") WHERE (returned_on IS NULL);

-- CreateIndex
CREATE INDEX "library_fine_status_idx" ON "library_fine"("status");

-- CreateIndex
CREATE UNIQUE INDEX "library_fine_loan_id_kind_key" ON "library_fine"("loan_id", "kind");

-- CreateIndex
CREATE INDEX "library_borrower_block_student_id_idx" ON "library_borrower_block"("student_id");

-- CreateIndex
CREATE INDEX "library_borrower_block_employee_id_idx" ON "library_borrower_block"("employee_id");

-- CreateIndex
CREATE UNIQUE INDEX "library_block_active_student_key" ON "library_borrower_block"("student_id") WHERE (lifted_at IS NULL);

-- CreateIndex
CREATE UNIQUE INDEX "library_block_active_employee_key" ON "library_borrower_block"("employee_id") WHERE (lifted_at IS NULL);

-- CreateIndex
CREATE UNIQUE INDEX "student_fee_charge_library_fine_key" ON "student_fee_charge"("source_ref") WHERE (source = 'LIBRARY'::"FeeChargeSource") AND (deleted_at IS NULL);

-- AddForeignKey
ALTER TABLE "library_book" ADD CONSTRAINT "library_book_category_id_fkey" FOREIGN KEY ("category_id") REFERENCES "library_category"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "library_copy" ADD CONSTRAINT "library_copy_book_id_fkey" FOREIGN KEY ("book_id") REFERENCES "library_book"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "library_loan" ADD CONSTRAINT "library_loan_copy_id_fkey" FOREIGN KEY ("copy_id") REFERENCES "library_copy"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "library_loan" ADD CONSTRAINT "library_loan_student_id_fkey" FOREIGN KEY ("student_id") REFERENCES "student"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "library_loan" ADD CONSTRAINT "library_loan_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "library_loan" ADD CONSTRAINT "library_loan_academic_session_id_fkey" FOREIGN KEY ("academic_session_id") REFERENCES "academic_session"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "library_loan" ADD CONSTRAINT "library_loan_issued_by_id_fkey" FOREIGN KEY ("issued_by_id") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "library_loan" ADD CONSTRAINT "library_loan_returned_by_id_fkey" FOREIGN KEY ("returned_by_id") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "library_fine" ADD CONSTRAINT "library_fine_loan_id_fkey" FOREIGN KEY ("loan_id") REFERENCES "library_loan"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "library_fine" ADD CONSTRAINT "library_fine_waived_by_id_fkey" FOREIGN KEY ("waived_by_id") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "library_borrower_block" ADD CONSTRAINT "library_borrower_block_student_id_fkey" FOREIGN KEY ("student_id") REFERENCES "student"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "library_borrower_block" ADD CONSTRAINT "library_borrower_block_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "library_borrower_block" ADD CONSTRAINT "library_borrower_block_blocked_by_id_fkey" FOREIGN KEY ("blocked_by_id") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "library_borrower_block" ADD CONSTRAINT "library_borrower_block_lifted_by_id_fkey" FOREIGN KEY ("lifted_by_id") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Hand-written CHECKs.
ALTER TABLE "library_category"
  ADD CONSTRAINT "library_category_name" CHECK (btrim("name") <> '' AND "name_key" = lower(btrim("name_key")) AND "name_key" <> ''),
  ADD CONSTRAINT "library_category_version" CHECK ("version" >= 1);

ALTER TABLE "library_book"
  ADD CONSTRAINT "library_book_title" CHECK (btrim("title") <> '' AND "title_key" <> ''),
  ADD CONSTRAINT "library_book_authors" CHECK (btrim("authors") <> ''),
  ADD CONSTRAINT "library_book_isbn" CHECK ("isbn" IS NULL OR "isbn" ~ '^([0-9]{9}[0-9X]|97[89][0-9]{10})$'),
  ADD CONSTRAINT "library_book_year" CHECK ("published_year" IS NULL OR "published_year" BETWEEN 1450 AND 2100),
  ADD CONSTRAINT "library_book_version" CHECK ("version" >= 1);

ALTER TABLE "library_copy"
  ADD CONSTRAINT "library_copy_accession" CHECK (btrim("accession_no") <> '' AND "accession_no" = btrim("accession_no")),
  ADD CONSTRAINT "library_copy_price" CHECK ("price" IS NULL OR "price" >= 0),
  ADD CONSTRAINT "library_copy_withdrawn" CHECK (("status" = 'WITHDRAWN') = ("withdrawn_reason" IS NOT NULL) AND ("withdrawn_reason" IS NULL OR btrim("withdrawn_reason") <> '')),
  ADD CONSTRAINT "library_copy_version" CHECK ("version" >= 1);

ALTER TABLE "library_loan"
  ADD CONSTRAINT "library_loan_borrower" CHECK (
    ("borrower_kind" = 'STUDENT' AND "student_id" IS NOT NULL AND "employee_id" IS NULL) OR
    ("borrower_kind" = 'EMPLOYEE' AND "employee_id" IS NOT NULL AND "student_id" IS NULL)),
  ADD CONSTRAINT "library_loan_dates" CHECK ("due_on" >= "issued_on" AND ("returned_on" IS NULL OR "returned_on" >= "issued_on")),
  ADD CONSTRAINT "library_loan_renewals" CHECK ("renewals" BETWEEN 0 AND 20),
  ADD CONSTRAINT "library_loan_returned_by" CHECK ("returned_by_id" IS NULL OR "returned_on" IS NOT NULL),
  ADD CONSTRAINT "library_loan_version" CHECK ("version" >= 1);

ALTER TABLE "library_fine"
  ADD CONSTRAINT "library_fine_amount" CHECK ("amount" > 0),
  ADD CONSTRAINT "library_fine_waived" CHECK (("status" = 'WAIVED') = ("waived_at" IS NOT NULL) AND ("status" = 'WAIVED') = ("waive_reason" IS NOT NULL)
    AND ("waive_reason" IS NULL OR btrim("waive_reason") <> '') AND ("waived_by_id" IS NULL OR "status" = 'WAIVED')),
  ADD CONSTRAINT "library_fine_settled" CHECK (("status" = 'SETTLED') = ("settled_note" IS NOT NULL) AND ("settled_note" IS NULL OR btrim("settled_note") <> '')),
  ADD CONSTRAINT "library_fine_version" CHECK ("version" >= 1);

ALTER TABLE "library_borrower_block"
  ADD CONSTRAINT "library_block_borrower" CHECK (
    ("borrower_kind" = 'STUDENT' AND "student_id" IS NOT NULL AND "employee_id" IS NULL) OR
    ("borrower_kind" = 'EMPLOYEE' AND "employee_id" IS NOT NULL AND "student_id" IS NULL)),
  ADD CONSTRAINT "library_block_reason" CHECK (btrim("reason") <> ''),
  ADD CONSTRAINT "library_block_lifted" CHECK (("lifted_at" IS NULL) = ("lift_reason" IS NULL) AND ("lift_reason" IS NULL OR btrim("lift_reason") <> '')
    AND ("lifted_at" IS NULL OR "lifted_at" >= "blocked_at") AND ("lifted_by_id" IS NULL OR "lifted_at" IS NOT NULL)),
  ADD CONSTRAINT "library_block_version" CHECK ("version" >= 1);

-- Fine lifecycle guard (see the header). Refusals use SQLSTATE 23514 (check_violation) like a CHECK.
CREATE FUNCTION "library_fine_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  borrower "LibraryBorrowerKind";
  live_charges integer;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW."status" <> 'OPEN' THEN
      RAISE EXCEPTION 'library_fine: a new fine must be OPEN' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  -- UPDATE / DELETE: this row is already locked and is its latest version. Charges are read below with a fresh snapshot,
  -- which only READ COMMITTED gives a trigger.
  IF TG_OP = 'DELETE' THEN
    IF current_setting('transaction_isolation') <> 'read committed' THEN
      RAISE EXCEPTION 'library_fine: status, amount and delete run at READ COMMITTED' USING ERRCODE = 'check_violation';
    END IF;
    IF EXISTS (SELECT 1 FROM "student_fee_charge" c WHERE c."source" = 'LIBRARY' AND c."source_ref" = OLD."id") THEN
      RAISE EXCEPTION 'library_fine: a fine with fee charges (live or history) is never deleted' USING ERRCODE = 'check_violation';
    END IF;
    RETURN OLD;
  END IF;
  IF (NEW."status" IS DISTINCT FROM OLD."status" OR NEW."amount" IS DISTINCT FROM OLD."amount")
      AND current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'library_fine: status, amount and delete run at READ COMMITTED' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."loan_id" IS DISTINCT FROM OLD."loan_id" OR NEW."kind" IS DISTINCT FROM OLD."kind" THEN
    RAISE EXCEPTION 'library_fine: loan and kind never change' USING ERRCODE = 'check_violation';
  END IF;
  SELECT count(*) INTO live_charges FROM "student_fee_charge" c
    WHERE c."source" = 'LIBRARY' AND c."source_ref" = NEW."id" AND c."deleted_at" IS NULL;
  IF NEW."amount" IS DISTINCT FROM OLD."amount" AND NOT (OLD."status" = 'OPEN' AND NEW."status" = 'OPEN' AND live_charges = 0) THEN
    RAISE EXCEPTION 'library_fine: the amount can change only while the fine is OPEN with no live fee charge' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."status" = OLD."status" THEN
    -- A final fine keeps its waiver / settlement details (waived_by_id may still become NULL: its FK is ON DELETE SET NULL).
    IF OLD."status" IN ('WAIVED', 'SETTLED') AND (NEW."waived_at" IS DISTINCT FROM OLD."waived_at"
        OR NEW."waive_reason" IS DISTINCT FROM OLD."waive_reason" OR NEW."settled_note" IS DISTINCT FROM OLD."settled_note"
        OR (NEW."waived_by_id" IS NOT NULL AND NEW."waived_by_id" IS DISTINCT FROM OLD."waived_by_id")) THEN
      RAISE EXCEPTION 'library_fine: a % fine is final', OLD."status" USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF NOT ((OLD."status" = 'OPEN' AND NEW."status" IN ('CHARGED', 'WAIVED', 'SETTLED'))
      OR (OLD."status" = 'CHARGED' AND NEW."status" = 'WAIVED')) THEN
    RAISE EXCEPTION 'library_fine: % -> % is not allowed', OLD."status", NEW."status" USING ERRCODE = 'check_violation';
  END IF;
  SELECT l."borrower_kind" INTO borrower FROM "library_loan" l WHERE l."id" = NEW."loan_id";
  IF NEW."status" = 'CHARGED' AND (borrower <> 'STUDENT' OR live_charges <> 1) THEN
    RAISE EXCEPTION 'library_fine: CHARGED needs a student loan and exactly one live LIBRARY fee charge' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."status" = 'SETTLED' AND borrower <> 'EMPLOYEE' THEN
    RAISE EXCEPTION 'library_fine: only a staff fine is SETTLED at the desk' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."status" = 'WAIVED' THEN
    IF live_charges <> 0 THEN
      RAISE EXCEPTION 'library_fine: remove the live LIBRARY fee charge before waiving' USING ERRCODE = 'check_violation';
    END IF;
    -- Before invoicing only (O12): no charge of this fine, live or soft-deleted, may sit on an invoice that is not CANCELLED.
    IF EXISTS (SELECT 1 FROM "student_fee_charge" c
        JOIN "fee_invoice_item" i ON i."charge_id" = c."id"
        JOIN "fee_invoice" v ON v."id" = i."invoice_id"
        WHERE c."source" = 'LIBRARY' AND c."source_ref" = NEW."id" AND v."status" <> 'CANCELLED') THEN
      RAISE EXCEPTION 'library_fine: a fine on an invoice that is not cancelled is never waived' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER "library_fine_guard" BEFORE INSERT OR UPDATE OR DELETE ON "library_fine"
  FOR EACH ROW EXECUTE FUNCTION "library_fine_guard"();

-- TRUNCATE skips row triggers: refuse it while any LIBRARY charge (live or history) points at a fine.
CREATE FUNCTION "library_fine_no_truncate"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM "student_fee_charge" c WHERE c."source" = 'LIBRARY') THEN
    RAISE EXCEPTION 'library_fine: fines with fee charges are never deleted (TRUNCATE refused)' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NULL;
END $$;

CREATE TRIGGER "library_fine_truncate_guard" BEFORE TRUNCATE ON "library_fine"
  FOR EACH STATEMENT EXECUTE FUNCTION "library_fine_no_truncate"();

-- LIBRARY fee-charge guard (see the header). Locks the fine row FOR UPDATE so it serializes with library_fine_guard.
CREATE FUNCTION "library_fee_charge_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  fine_status "LibraryFineStatus";
  fine_amount numeric(12,2);
  fine_loan text;
  loan_kind "LibraryBorrowerKind";
  loan_student text;
  must_match boolean := TG_OP = 'INSERT';
BEGIN
  IF TG_OP = 'UPDATE' THEN
    -- Checked when the charge is created or becomes live again; a soft delete only takes the fine lock below.
    must_match := NEW."deleted_at" IS NULL AND OLD."deleted_at" IS NOT NULL;
    IF NEW."source" IS DISTINCT FROM OLD."source" THEN
      RAISE EXCEPTION 'student_fee_charge: a charge never changes to or from source LIBRARY' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW."source_ref" IS DISTINCT FROM OLD."source_ref" OR NEW."student_id" IS DISTINCT FROM OLD."student_id"
        OR NEW."amount" IS DISTINCT FROM OLD."amount" THEN
      RAISE EXCEPTION 'student_fee_charge: a LIBRARY charge''s fine, student and amount never change' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  SELECT f."status", f."amount", f."loan_id" INTO fine_status, fine_amount, fine_loan
    FROM "library_fine" f WHERE f."id" = NEW."source_ref" FOR UPDATE;
  IF must_match THEN
    IF FOUND THEN
      SELECT l."borrower_kind", l."student_id" INTO loan_kind, loan_student FROM "library_loan" l WHERE l."id" = fine_loan;
    END IF;
    IF NOT FOUND OR fine_status NOT IN ('OPEN', 'CHARGED') OR fine_amount <> NEW."amount"
        OR loan_kind <> 'STUDENT' OR loan_student IS DISTINCT FROM NEW."student_id" THEN
      RAISE EXCEPTION 'student_fee_charge: a LIBRARY charge must match an open or charged fine of the same student and amount' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER "library_fee_charge_insert_guard" BEFORE INSERT ON "student_fee_charge"
  FOR EACH ROW WHEN (NEW."source" = 'LIBRARY') EXECUTE FUNCTION "library_fee_charge_guard"();

CREATE TRIGGER "library_fee_charge_update_guard" BEFORE UPDATE OF "source", "source_ref", "student_id", "amount", "deleted_at" ON "student_fee_charge"
  FOR EACH ROW WHEN (OLD."source" = 'LIBRARY' OR NEW."source" = 'LIBRARY') EXECUTE FUNCTION "library_fee_charge_guard"();

-- A LIBRARY charge is history: soft delete (UPDATE deleted_at) only. A physical row DELETE is refused unless this
-- transaction set the maintenance switch (test clean-up); even then the fine row is locked. This function serves ONLY
-- the row-level BEFORE DELETE trigger below and refuses any other use, so the switch can't permit another operation.
CREATE FUNCTION "library_fee_charge_no_delete"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP <> 'DELETE' OR TG_LEVEL <> 'ROW' THEN
    RAISE EXCEPTION 'library_fee_charge_no_delete: row-level DELETE trigger only' USING ERRCODE = 'restrict_violation';
  END IF;
  IF current_setting('school_erp.allow_library_charge_delete', true) IS DISTINCT FROM 'on' THEN
    RAISE EXCEPTION 'student_fee_charge: a LIBRARY charge is never physically deleted (soft-delete it with deleted_at)' USING ERRCODE = 'restrict_violation';
  END IF;
  PERFORM 1 FROM "library_fine" f WHERE f."id" = OLD."source_ref" FOR UPDATE;
  RETURN OLD;
END $$;

CREATE TRIGGER "library_fee_charge_delete_guard" BEFORE DELETE ON "student_fee_charge"
  FOR EACH ROW WHEN (OLD."source" = 'LIBRARY') EXECUTE FUNCTION "library_fee_charge_no_delete"();

-- TRUNCATE skips row triggers: refuse it whenever any LIBRARY charge exists. Deliberately a separate function that never
-- reads the maintenance switch, so no setting can permit it.
CREATE FUNCTION "library_fee_charge_no_truncate"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM "student_fee_charge" c WHERE c."source" = 'LIBRARY') THEN
    RAISE EXCEPTION 'student_fee_charge: LIBRARY charges are never physically deleted (TRUNCATE refused)' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NULL;
END $$;

CREATE TRIGGER "library_fee_charge_truncate_guard" BEFORE TRUNCATE ON "student_fee_charge"
  FOR EACH STATEMENT EXECUTE FUNCTION "library_fee_charge_no_truncate"();

COMMIT;
