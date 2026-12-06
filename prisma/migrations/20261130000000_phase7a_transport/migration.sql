-- Phase 7A-M1: transport (PHASE_7_PLAN.md §5 migration E; O2–O10, O36, O37 approved 2026-11-26; ADR-049). Generated
-- offline by `prisma migrate diff --from-schema <previous schema> --to-schema prisma/schema.prisma --script` (no
-- database touched), then hand-edited: one transaction, lock_timeout, 28 CHECKs.
-- Expand-only: seven enums, seven new tables, their indexes, foreign keys and CHECKs. No existing table changes (only
-- new FKs pointing at academic_session, student_enrollment, employee, stored_file and user). No backfill.
--   transport_vehicle     — vehicles; one live row per canonical registration number (partial unique, soft delete).
--   vehicle_document      — RC / insurance / fitness / permit / PUC / road tax / other; one CURRENT per type except
--                           OTHER (partial unique); PRIVATE file (RESTRICT); expiry partial index for alerts.
--   transport_crew        — an employee XOR an external person; a DRIVER has a licence number + expiry; one ACTIVE
--                           crew row per licence number (partial unique).
--   transport_fare_slab   — fare zones per session (O3): amount per installment, optional one-way amount.
--   transport_route       — per session, unique code; vehicle / driver / attendant optional; optional lower seat cap.
--   transport_stop        — ordered stops (unique sequence per route); same-session fare slab via composite FK.
--   student_transport     — the allocation: composite FKs keep enrollment, route and stop in one session and the stop
--                           on its route; ONE LIVE allocation per student per session (partial unique).
-- Deviation from the plan text (same invariant): U(route_id, sequence) is an ordinary unique index, not a DEFERRABLE
-- constraint; the service reorders stops in two phases (negative then final sequences) inside one transaction. Prisma
-- cannot declare a deferrable constraint, so this keeps the schema free of drift.
-- Review status: SQL approved by the owner 2026-12-06. Apply to development first, then Test; never Production without separate approval.
--
-- Rollback (comment only — development/Test; all tables are new, so nothing else is lost):
--   DROP TABLE "student_transport", "transport_stop", "transport_route", "transport_fare_slab", "transport_crew",
--     "vehicle_document", "transport_vehicle";
--   DROP TYPE "TransportAllocationStatus", "TransportMode", "TransportCrewRole", "VehicleDocumentType", "VehicleStatus",
--     "VehicleOwnership", "VehicleKind";
--   DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20261130000000_phase7a_transport';

-- All-or-nothing: any failure leaves the database exactly as it was.
BEGIN;
-- Fail after 5 s instead of waiting behind (and blocking everyone behind) another transaction's lock.
SET LOCAL lock_timeout = '5s';
-- CreateEnum
CREATE TYPE "VehicleKind" AS ENUM ('BUS', 'MINIBUS', 'VAN', 'CAR', 'OTHER');

-- CreateEnum
CREATE TYPE "VehicleOwnership" AS ENUM ('OWNED', 'CONTRACTED');

-- CreateEnum
CREATE TYPE "VehicleStatus" AS ENUM ('ACTIVE', 'OUT_OF_SERVICE', 'RETIRED');

-- CreateEnum
CREATE TYPE "VehicleDocumentType" AS ENUM ('RC', 'INSURANCE', 'FITNESS', 'PERMIT', 'PUC', 'ROAD_TAX', 'OTHER');

-- CreateEnum
CREATE TYPE "TransportCrewRole" AS ENUM ('DRIVER', 'CONDUCTOR', 'ATTENDANT');

-- CreateEnum
CREATE TYPE "TransportMode" AS ENUM ('BOTH', 'PICKUP', 'DROP');

-- CreateEnum
CREATE TYPE "TransportAllocationStatus" AS ENUM ('LIVE', 'ENDED');

-- CreateTable
CREATE TABLE "transport_vehicle" (
    "id" TEXT NOT NULL,
    "registration_no" VARCHAR(15) NOT NULL,
    "label" VARCHAR(40) NOT NULL,
    "kind" "VehicleKind" NOT NULL,
    "seating_capacity" SMALLINT NOT NULL,
    "ownership" "VehicleOwnership" NOT NULL,
    "contractor_name" VARCHAR(120),
    "status" "VehicleStatus" NOT NULL DEFAULT 'ACTIVE',
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "deleted_at" TIMESTAMPTZ(3),

    CONSTRAINT "transport_vehicle_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "vehicle_document" (
    "id" TEXT NOT NULL,
    "vehicle_id" TEXT NOT NULL,
    "type" "VehicleDocumentType" NOT NULL,
    "label" VARCHAR(60),
    "number" VARCHAR(40),
    "issued_on" DATE NOT NULL,
    "expires_on" DATE,
    "file_id" TEXT NOT NULL,
    "created_by_id" TEXT,
    "superseded_at" TIMESTAMPTZ(3),
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "deleted_at" TIMESTAMPTZ(3),

    CONSTRAINT "vehicle_document_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "transport_crew" (
    "id" TEXT NOT NULL,
    "role" "TransportCrewRole" NOT NULL,
    "employee_id" TEXT,
    "external_name" VARCHAR(120),
    "external_phone" VARCHAR(10),
    "agency" VARCHAR(120),
    "licence_no" VARCHAR(20),
    "licence_expires_on" DATE,
    "licence_file_id" TEXT,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "transport_crew_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "transport_fare_slab" (
    "id" TEXT NOT NULL,
    "academic_session_id" TEXT NOT NULL,
    "name" VARCHAR(60) NOT NULL,
    "name_key" VARCHAR(60) NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "one_way_amount" DECIMAL(12,2),
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "transport_fare_slab_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "transport_route" (
    "id" TEXT NOT NULL,
    "academic_session_id" TEXT NOT NULL,
    "code" VARCHAR(20) NOT NULL,
    "name" VARCHAR(80) NOT NULL,
    "vehicle_id" TEXT,
    "driver_crew_id" TEXT,
    "attendant_crew_id" TEXT,
    "seat_cap" SMALLINT,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "transport_route_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "transport_stop" (
    "id" TEXT NOT NULL,
    "route_id" TEXT NOT NULL,
    "academic_session_id" TEXT NOT NULL,
    "name" VARCHAR(80) NOT NULL,
    "sequence" SMALLINT NOT NULL,
    "pickup_time" TIME(0),
    "drop_time" TIME(0),
    "fare_slab_id" TEXT NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "transport_stop_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "student_transport" (
    "id" TEXT NOT NULL,
    "student_id" TEXT NOT NULL,
    "academic_session_id" TEXT NOT NULL,
    "route_id" TEXT NOT NULL,
    "stop_id" TEXT NOT NULL,
    "mode" "TransportMode" NOT NULL,
    "start_on" DATE NOT NULL,
    "end_on" DATE,
    "status" "TransportAllocationStatus" NOT NULL DEFAULT 'LIVE',
    "ended_reason" VARCHAR(200),
    "created_by_id" TEXT,
    "ended_by_id" TEXT,
    "ended_at" TIMESTAMPTZ(3),
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "student_transport_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "transport_vehicle_status_idx" ON "transport_vehicle"("status");

-- CreateIndex
CREATE UNIQUE INDEX "transport_vehicle_live_reg_key" ON "transport_vehicle"("registration_no") WHERE (deleted_at IS NULL);

-- CreateIndex
CREATE UNIQUE INDEX "vehicle_document_file_id_key" ON "vehicle_document"("file_id");

-- CreateIndex
CREATE INDEX "vehicle_document_current_expiry_idx" ON "vehicle_document"("expires_on") WHERE (superseded_at IS NULL) AND (deleted_at IS NULL);

-- CreateIndex
CREATE INDEX "vehicle_document_vehicle_id_idx" ON "vehicle_document"("vehicle_id");

-- CreateIndex
CREATE UNIQUE INDEX "vehicle_document_current_key" ON "vehicle_document"("vehicle_id", "type") WHERE (superseded_at IS NULL) AND (deleted_at IS NULL) AND (type <> 'OTHER'::"VehicleDocumentType");

-- CreateIndex
CREATE UNIQUE INDEX "transport_crew_employee_id_key" ON "transport_crew"("employee_id");

-- CreateIndex
CREATE UNIQUE INDEX "transport_crew_licence_file_id_key" ON "transport_crew"("licence_file_id");

-- CreateIndex
CREATE INDEX "transport_crew_licence_expiry_idx" ON "transport_crew"("licence_expires_on") WHERE (is_active);

-- CreateIndex
CREATE UNIQUE INDEX "transport_crew_active_licence_key" ON "transport_crew"("licence_no") WHERE ((licence_no IS NOT NULL) AND is_active);

-- CreateIndex
CREATE UNIQUE INDEX "transport_fare_slab_academic_session_id_name_key_key" ON "transport_fare_slab"("academic_session_id", "name_key");

-- CreateIndex
CREATE UNIQUE INDEX "transport_fare_slab_id_session_key" ON "transport_fare_slab"("id", "academic_session_id");

-- CreateIndex
CREATE INDEX "transport_route_vehicle_id_idx" ON "transport_route"("vehicle_id");

-- CreateIndex
CREATE UNIQUE INDEX "transport_route_academic_session_id_code_key" ON "transport_route"("academic_session_id", "code");

-- CreateIndex
CREATE UNIQUE INDEX "transport_route_id_session_key" ON "transport_route"("id", "academic_session_id");

-- CreateIndex
CREATE INDEX "transport_stop_fare_slab_id_idx" ON "transport_stop"("fare_slab_id");

-- CreateIndex
CREATE UNIQUE INDEX "transport_stop_route_id_sequence_key" ON "transport_stop"("route_id", "sequence");

-- CreateIndex
CREATE UNIQUE INDEX "transport_stop_id_route_key" ON "transport_stop"("id", "route_id");

-- CreateIndex
CREATE INDEX "student_transport_route_id_status_idx" ON "student_transport"("route_id", "status");

-- CreateIndex
CREATE INDEX "student_transport_student_id_idx" ON "student_transport"("student_id");

-- CreateIndex
CREATE UNIQUE INDEX "student_transport_live_key" ON "student_transport"("student_id", "academic_session_id") WHERE (status = 'LIVE'::"TransportAllocationStatus");

-- AddForeignKey
ALTER TABLE "vehicle_document" ADD CONSTRAINT "vehicle_document_vehicle_id_fkey" FOREIGN KEY ("vehicle_id") REFERENCES "transport_vehicle"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vehicle_document" ADD CONSTRAINT "vehicle_document_file_id_fkey" FOREIGN KEY ("file_id") REFERENCES "stored_file"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vehicle_document" ADD CONSTRAINT "vehicle_document_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transport_crew" ADD CONSTRAINT "transport_crew_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transport_crew" ADD CONSTRAINT "transport_crew_licence_file_id_fkey" FOREIGN KEY ("licence_file_id") REFERENCES "stored_file"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transport_fare_slab" ADD CONSTRAINT "transport_fare_slab_academic_session_id_fkey" FOREIGN KEY ("academic_session_id") REFERENCES "academic_session"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transport_route" ADD CONSTRAINT "transport_route_academic_session_id_fkey" FOREIGN KEY ("academic_session_id") REFERENCES "academic_session"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transport_route" ADD CONSTRAINT "transport_route_vehicle_id_fkey" FOREIGN KEY ("vehicle_id") REFERENCES "transport_vehicle"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transport_route" ADD CONSTRAINT "transport_route_driver_crew_id_fkey" FOREIGN KEY ("driver_crew_id") REFERENCES "transport_crew"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transport_route" ADD CONSTRAINT "transport_route_attendant_crew_id_fkey" FOREIGN KEY ("attendant_crew_id") REFERENCES "transport_crew"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transport_stop" ADD CONSTRAINT "transport_stop_route_id_academic_session_id_fkey" FOREIGN KEY ("route_id", "academic_session_id") REFERENCES "transport_route"("id", "academic_session_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transport_stop" ADD CONSTRAINT "transport_stop_fare_slab_id_academic_session_id_fkey" FOREIGN KEY ("fare_slab_id", "academic_session_id") REFERENCES "transport_fare_slab"("id", "academic_session_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "student_transport" ADD CONSTRAINT "student_transport_student_id_academic_session_id_fkey" FOREIGN KEY ("student_id", "academic_session_id") REFERENCES "student_enrollment"("student_id", "academic_session_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "student_transport" ADD CONSTRAINT "student_transport_route_id_academic_session_id_fkey" FOREIGN KEY ("route_id", "academic_session_id") REFERENCES "transport_route"("id", "academic_session_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "student_transport" ADD CONSTRAINT "student_transport_stop_id_route_id_fkey" FOREIGN KEY ("stop_id", "route_id") REFERENCES "transport_stop"("id", "route_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "student_transport" ADD CONSTRAINT "student_transport_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "student_transport" ADD CONSTRAINT "student_transport_ended_by_id_fkey" FOREIGN KEY ("ended_by_id") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- Hand-written CHECKs.
-- Vehicles: canonical registration (letters / digits, upper case), 1–100 seats, a contractor only on contracted
-- vehicles, non-blank names.
ALTER TABLE "transport_vehicle"
  ADD CONSTRAINT "transport_vehicle_registration" CHECK ("registration_no" ~ '^[A-Z0-9]{4,15}$'),
  ADD CONSTRAINT "transport_vehicle_seats" CHECK ("seating_capacity" BETWEEN 1 AND 100),
  ADD CONSTRAINT "transport_vehicle_label" CHECK (btrim("label") <> ''),
  ADD CONSTRAINT "transport_vehicle_contractor" CHECK (("contractor_name" IS NULL OR btrim("contractor_name") <> '') AND ("ownership" = 'CONTRACTED' OR "contractor_name" IS NULL)),
  ADD CONSTRAINT "transport_vehicle_version" CHECK ("version" >= 1);

-- Vehicle documents: OTHER needs a (non-blank) label; expiry not before issue.
ALTER TABLE "vehicle_document"
  ADD CONSTRAINT "vehicle_document_other_label" CHECK ("type" <> 'OTHER' OR ("label" IS NOT NULL AND btrim("label") <> '')),
  ADD CONSTRAINT "vehicle_document_dates" CHECK ("expires_on" IS NULL OR "expires_on" >= "issued_on"),
  ADD CONSTRAINT "vehicle_document_version" CHECK ("version" >= 1);

-- Crew: exactly one of employee / external person; phone and agency only for an external person; a 10-digit phone;
-- a DRIVER has a licence number and expiry; canonical licence number.
ALTER TABLE "transport_crew"
  ADD CONSTRAINT "transport_crew_identity" CHECK (("employee_id" IS NULL) <> ("external_name" IS NULL)),
  ADD CONSTRAINT "transport_crew_external" CHECK ("external_name" IS NOT NULL OR ("external_phone" IS NULL AND "agency" IS NULL)),
  ADD CONSTRAINT "transport_crew_name" CHECK ("external_name" IS NULL OR btrim("external_name") <> ''),
  ADD CONSTRAINT "transport_crew_phone" CHECK ("external_phone" IS NULL OR "external_phone" ~ '^[0-9]{10}$'),
  ADD CONSTRAINT "transport_crew_driver_licence" CHECK ("role" <> 'DRIVER' OR ("licence_no" IS NOT NULL AND "licence_expires_on" IS NOT NULL)),
  ADD CONSTRAINT "transport_crew_licence" CHECK ("licence_no" IS NULL OR "licence_no" ~ '^[A-Z0-9]{6,20}$'),
  ADD CONSTRAINT "transport_crew_version" CHECK ("version" >= 1);

-- Fare slabs: amounts never negative; non-blank name.
ALTER TABLE "transport_fare_slab"
  ADD CONSTRAINT "transport_fare_slab_amount" CHECK ("amount" >= 0 AND ("one_way_amount" IS NULL OR "one_way_amount" >= 0)),
  ADD CONSTRAINT "transport_fare_slab_name" CHECK (btrim("name") <> '' AND btrim("name_key") <> ''),
  ADD CONSTRAINT "transport_fare_slab_version" CHECK ("version" >= 1);

-- Routes: a seat cap is 1–100 (≤ the vehicle's seats is checked by the service); non-blank code and name.
ALTER TABLE "transport_route"
  ADD CONSTRAINT "transport_route_seat_cap" CHECK ("seat_cap" IS NULL OR "seat_cap" BETWEEN 1 AND 100),
  ADD CONSTRAINT "transport_route_names" CHECK (btrim("code") <> '' AND btrim("name") <> ''),
  ADD CONSTRAINT "transport_route_version" CHECK ("version" >= 1);

-- Stops: positive sequence; non-blank name.
ALTER TABLE "transport_stop"
  ADD CONSTRAINT "transport_stop_sequence" CHECK ("sequence" >= 1),
  ADD CONSTRAINT "transport_stop_name" CHECK (btrim("name") <> ''),
  ADD CONSTRAINT "transport_stop_version" CHECK ("version" >= 1);

-- Allocations: end not before start; ENDED exactly when it has an end date and an end time; a reason only when ended.
ALTER TABLE "student_transport"
  ADD CONSTRAINT "student_transport_dates" CHECK ("end_on" IS NULL OR "end_on" >= "start_on"),
  ADD CONSTRAINT "student_transport_ended" CHECK (("status" = 'ENDED') = ("end_on" IS NOT NULL AND "ended_at" IS NOT NULL)),
  ADD CONSTRAINT "student_transport_reason" CHECK ("ended_reason" IS NULL OR ("status" = 'ENDED' AND btrim("ended_reason") <> '')),
  ADD CONSTRAINT "student_transport_version" CHECK ("version" >= 1);

COMMIT;
