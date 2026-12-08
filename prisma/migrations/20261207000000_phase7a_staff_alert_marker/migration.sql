-- Phase 7A (KI-115, owner decision 2026-12-06): durable de-duplication of staff alert stages. Generated offline by
-- `prisma migrate diff --from-schema <previous schema> --to-schema prisma/schema.prisma --script` (no database
-- touched), then hand-edited: one transaction, lock_timeout, one CHECK.
-- Expand-only: one new table; no existing table changes; no backfill (the first run after deploy records markers
-- for stages already alerted — their notification rows still de-duplicate the delivery).
--   staff_alert_marker — one row per alert key ("vehdoc:<documentId>:<threshold>",
--                        "crewlic:<crewId>:<expiresOn>:<threshold>"). Written after delivery; never deleted by the
--                        90-day notification retention, so an expiry stage is alerted once per item for good. A renewal
--                        (new document id / new licence expiry date) has a new key and alerts again. Holds ids and
--                        dates only — no personal or sensitive data.
-- Review status: SQL approved by the owner 2026-12-08. Apply to development first, then Test; never Production without separate approval.
--
-- Rollback (comment only — development/Test; the table is new, so nothing else is lost; stages would then follow
-- the 90-day notification retention again):
--   DROP TABLE "staff_alert_marker";
--   DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20261207000000_phase7a_staff_alert_marker';

-- All-or-nothing: any failure leaves the database exactly as it was.
BEGIN;
-- Fail after 5 s instead of waiting behind (and blocking everyone behind) another transaction's lock.
SET LOCAL lock_timeout = '5s';

-- CreateTable
CREATE TABLE "staff_alert_marker" (
    "id" TEXT NOT NULL,
    "alert_key" VARCHAR(120) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "staff_alert_marker_pkey" PRIMARY KEY ("id"),
    -- A staff key: "<prefix>:<rest>" with a lower-case prefix and a non-empty rest (the same shape the inbox accepts).
    CONSTRAINT "staff_alert_marker_key_shape" CHECK ("alert_key" ~ '^[a-z]{2,20}:.+$')
);

-- CreateIndex — the de-duplication itself (ON CONFLICT DO NOTHING); also serves the "already sent?" lookup.
CREATE UNIQUE INDEX "staff_alert_marker_alert_key_key" ON "staff_alert_marker"("alert_key");

COMMIT;
