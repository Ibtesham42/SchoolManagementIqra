-- =====================================================================================================================
-- Least-privilege database roles (KI-024, KI-106) — DRAFT FOR OWNER REVIEW, 2026-12-22.
--
-- NOT a Prisma migration and NOT executed by anything in this repository. It is applied by the owner (or with the
-- owner's explicit approval naming the branch) first on the Neon `test` branch, proven there (Phase 10 plan §3), and
-- only then on `production`. Passwords are NEVER written here: set them in the Neon console (Roles → reset password),
-- which shows the value once; store it in the school's password manager.
--
-- Model:
--   school_erp_owner    owns every table, sequence, function and trigger; used ONLY by `prisma migrate deploy` and
--                       the seed (DIRECT_URL). On Neon this is the existing database owner role (e.g. neondb_owner).
--   school_erp_app      the runtime role (DATABASE_URL, pooled). NOT the owner, so it cannot ALTER TABLE, DISABLE
--                       TRIGGER, DROP or TRUNCATE (KI-106). Data access only, with append-only tables narrowed.
--   school_erp_readonly backups (pg_dump), the read-only drills and reporting; SELECT only.
--
-- Checked against the code (2026-12-22): src/ and scripts/ run no DDL, TRUNCATE or DISABLE TRIGGER at runtime; the
-- only trigger toggling is in the integration-test cleanup on the Test branch, which keeps using the owner role.
-- =====================================================================================================================

-- Replace neondb_owner below if the owner role has another name. Run as the owner role, connected to the app database.

-- 1. Roles (LOGIN; the passwords are set afterwards in the Neon console, never in this file).
CREATE ROLE school_erp_app LOGIN NOINHERIT NOCREATEDB NOCREATEROLE NOREPLICATION;
CREATE ROLE school_erp_readonly LOGIN NOINHERIT NOCREATEDB NOCREATEROLE NOREPLICATION;

-- Neither role may create objects anywhere.
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
REVOKE ALL ON DATABASE neondb FROM PUBLIC;
GRANT CONNECT ON DATABASE neondb TO school_erp_app, school_erp_readonly;
GRANT USAGE ON SCHEMA public TO school_erp_app, school_erp_readonly;

-- 2. Runtime role: data access on every application table …
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO school_erp_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO school_erp_app;   -- audit_log identity, etc.
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO school_erp_app;         -- trigger functions run as invoker

-- … narrowed where the data is append-only. The triggers (S-07, review 5A M1) stay as a second layer; these grants
-- make tampering impossible even for a compromised application, which can no longer disable the triggers.
REVOKE UPDATE, DELETE ON audit_log FROM school_erp_app;                   -- append-only audit (S-07)
REVOKE DELETE ON fee_payment FROM school_erp_app;                         -- receipts: cancelled, never deleted
REVOKE DELETE ON fee_payment_allocation FROM school_erp_app;
-- fee_payment / fee_payment_allocation keep UPDATE: cancellation and print counts are updates whose allowed columns the
-- immutability triggers already enforce.

-- Migration history is the owner's alone.
REVOKE ALL ON _prisma_migrations FROM school_erp_app;

-- 3. Read-only role.
GRANT SELECT ON ALL TABLES IN SCHEMA public TO school_erp_readonly;
GRANT SELECT ON ALL SEQUENCES IN SCHEMA public TO school_erp_readonly;
ALTER ROLE school_erp_readonly SET default_transaction_read_only = on;

-- 4. Future tables created by later migrations get the same grants automatically. A migration that adds another
--    append-only table must add its own REVOKE (checked in the migration review).
ALTER DEFAULT PRIVILEGES FOR ROLE neondb_owner IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO school_erp_app;
ALTER DEFAULT PRIVILEGES FOR ROLE neondb_owner IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO school_erp_app;
ALTER DEFAULT PRIVILEGES FOR ROLE neondb_owner IN SCHEMA public
  GRANT EXECUTE ON FUNCTIONS TO school_erp_app;
ALTER DEFAULT PRIVILEGES FOR ROLE neondb_owner IN SCHEMA public
  GRANT SELECT ON TABLES TO school_erp_readonly;

-- 5. Safety limits for the runtime role (match the app's own limits; a runaway query can't hold Neon compute).
ALTER ROLE school_erp_app SET statement_timeout = '30s';
ALTER ROLE school_erp_app SET idle_in_transaction_session_timeout = '60s';
ALTER ROLE school_erp_app SET lock_timeout = '10s';

-- =====================================================================================================================
-- Verification (run as school_erp_app on the Test branch; every statement must FAIL with "permission denied" or
-- "must be owner"), recorded in the Phase 10 plan §3 evidence:
--   UPDATE audit_log SET action = action WHERE false;
--   DELETE FROM audit_log WHERE false;
--   ALTER TABLE fee_payment DISABLE TRIGGER fee_payment_immutable;
--   DELETE FROM fee_payment WHERE false;
--   TRUNCATE notification;
--   CREATE TABLE x (id int);
--   SELECT * FROM _prisma_migrations LIMIT 1;
-- And as school_erp_readonly: INSERT INTO notification … must fail (read-only transaction).
-- Then the full integration + e2e suites run with DATABASE_URL = school_erp_app (migrations with the owner role).
-- =====================================================================================================================
