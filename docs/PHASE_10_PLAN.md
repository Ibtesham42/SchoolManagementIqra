# Phase 10 plan: production readiness

> **Host decided 2026-12-23: Vercel only (ADR-062).** The host comparison below is kept as history; the steps are in VERCEL_DEPLOYMENT.md.

**Status:** DRAFT for owner approval (2026-12-22). Design and preparation only; nothing deployed, no database touched. Every Production step (host account, migrations, seed, deployment, DNS) needs the owner's explicit approval. Builds on: DEPLOYMENT.md, BACKUP_AND_RECOVERY.md, FREE_TIER.md, SECURITY.md, ADR-016 (free only, no payment method), ADR-018 (storage abstraction), ADR-024 (dynamic pages, nonce CSP). No approved decision is changed here; where a choice is needed it is listed in §9.

---

## 1. Production host (KI-007)

What the app needs from a host (checked against the code): a Node 26 server running the standalone build (`node server.js`); native modules `@node-rs/argon2` and `sharp` (libvips); server-side PDF rendering; Next.js `after()` post-response work (password reset); per-request nonce CSP (every page dynamic); private files on an encrypted local disk (`PRIVATE_STORAGE_DRIVER=local`) or an S3-compatible bucket (driver not built yet, KI-034); a daily HTTPS call for the cleanup cron.

| Option | Cost / card | Fits the app? | Institutional use allowed? | Verdict |
|---|---|---|---|---|
| **School-operated server or PC** + Cloudflare Tunnel (free) | Hardware only; no card | **Yes, as-is:** standalone Node, local encrypted disk, host cron | Yes (the school runs it) | **Recommended** for zero recurring cost. Needs a UPS, OS updates, the backup routine in §4 and an off-site copy |
| Small paid VPS (any provider) | Monthly fee + card | Yes, as-is | Yes | Best reliability per effort; **breaks ADR-016** — only with explicit owner approval of the cost |
| Oracle Cloud Always Free VM | Free; card for identity check | Yes, as-is | Possibly | Card conflicts with ADR-016 (FREE_TIER.md) — owner decision |
| Netlify Free | Free; credit-limited | Only with the S3 driver (no persistent disk) and serverless limits on PDF / import work; `after()` support to confirm | Marketing says commercial projects are fine; legal text not confirmed; the agreement mentions fees above the free usage tier | Not recommended for v1 |
| Koyeb Free | Free; card requirement unclear (sources disagree, 2026) | One 512 MB / 0.1 vCPU instance, sleeps when idle; no persistent disk | Unclear | Not recommended |
| Cloudflare Workers Free | Free | **No:** 10 ms CPU, 128 MB, 3 MiB bundle; native modules unsupported | — | Excluded |
| Vercel Hobby / Render Free | Free | — | **No** (non-commercial / not for production) | Excluded (FREE_TIER.md) |

**Recommendation:** a school-operated server (Linux or Windows) running the standalone build under a service manager, behind a Cloudflare Tunnel (free) for HTTPS without opening ports; Neon Free `production` branch; local encrypted private storage on that server with nightly off-site backup (§4). If the school prefers no hardware, a small paid VPS is the only option that fits without code changes — that is a cost decision for the owner.

## 2. Encrypted private-file storage (KI-034, KI-047)

Already built: private files are encrypted by the app (AES-256-GCM, key version stored per file) **before** any driver sees them (ADR-018); random storage keys; downloads only through the authorized route; `files:backup` / `files:verify`.

- **Local driver (recommended host):** `PRIVATE_STORAGE_LOCAL_DIR` on a separate data volume, outside the app folder, owned by the service account, permissions 0700; full-disk encryption (BitLocker / LUKS) as a second layer against a stolen disk.
- **S3-compatible driver (only if the host has no persistent disk, or for off-site copies):** implements the existing `StorageDriver` interface (`put / get / delete / exists / listPrivate`). Design:
  - No new dependency: AWS Signature V4 over `fetch` with `node:crypto` (about 150 lines), so no large SDK enters the bundle.
  - Private bucket only; the driver refuses to start if the bucket answers anonymous reads (startup probe).
  - Keys stay `private/<yyyy>/<mm>/<random>`; objects stored as ciphertext with `Content-Type: application/octet-stream`; no original file name, no metadata.
  - `listPrivate` via ListObjectsV2 with a continuation token, capped at `LIST_PRIVATE_MAX`.
  - Tests: unit tests against a local in-process fake S3 endpoint (signature check, errors, pagination, refusal of a public bucket); no external service in CI.
  - Credentials: `S3_*` env variables only (already documented); a bucket-scoped key with no list-buckets / admin rights.
- **Key management:** unchanged (BACKUP_AND_RECOVERY "Keys and secrets"): `DATA_ENCRYPTION_KEY` + version in the server environment and the password manager; rotation = new version, old versions kept until re-encryption finishes.

## 3. Least-privilege database roles (KI-024, KI-106)

Draft SQL: **`docs/sql/least_privilege_roles.sql`** (review only, not a migration, not executed).
- `school_erp_owner` (existing owner role): migrations and seed only, through `DIRECT_URL`.
- `school_erp_app` (runtime, pooled `DATABASE_URL`): not the owner, so it can't alter tables or disable triggers; no UPDATE / DELETE on `audit_log`; no DELETE on receipts / allocations (the app only updates them: cancel / reverse, checked in `receipts.service.ts`); no access to `_prisma_migrations`; statement / idle / lock timeouts.
- `school_erp_readonly`: backups, drills, reporting; read-only by default.
- **Proof on Test (approval):** apply the SQL on the `test` branch; run the refusal checks listed at the end of the SQL file as `school_erp_app`; then the full integration + e2e regression with `DATABASE_URL` = `school_erp_app` (the test cleanup keeps the owner role). Only then Production.
- Checked: `src/` and `scripts/` run no DDL, `TRUNCATE` or trigger changes at runtime.

## 4. Backup and restore

Targets (BACKUP_AND_RECOVERY): **RPO ≤ 24 h** (minutes inside Neon's 6-hour PITR window), **RTO ≤ 4 h**.

| What | How | When | Kept |
|---|---|---|---|
| Database | `pg_dump -Fc --no-owner` as `school_erp_readonly` with PostgreSQL **18** client tools (KI-046), encrypted (`.scbak` / 7-Zip AES-256), copied off the server | daily, quiet hour | 30 daily, 12 monthly, one per academic year permanently |
| Database | Neon PITR (Free: 6 h) | continuous | 6 h — incident recovery only, not a backup |
| Private + public files | `files:backup --dest <folder>` right after the database dump (same quiet window; database first) | daily | as the database |
| Off-site copy | the encrypted dump + the files folder (private blobs are already ciphertext) to a second location the school controls (external disk rotated weekly, or a private bucket via the S3 driver) | daily / weekly | as above |
| Keys | password manager (never next to a backup) | on change | while any data uses them |

- **Scheduling:** a host scheduled task runs `scripts/backup` steps in order: dump → files backup → `files:verify --dest` → off-site copy → a status line for the planned Super Admin "Backups" page; failure sends an alert (§6).
- **Drills (A7, before go-live, then each term):** (1) `pg_dump` / `pg_restore` into a disposable Neon branch (child of production, explicit parent id), counts + checksums vs the source, sample receipts / slips regenerate identically; (2) a real private-file drill with synthetic documents (KI-047): back up, restore into an empty folder, `files:verify` against the restored database, 0 problems; (3) timed end-to-end restore to prove the RTO. Each run gets a row in the BACKUP_AND_RECOVERY drill log.
- **Missing tooling to build (offline, then reviewed):** a `files:restore` command (today a manual copy, KI-047) and the backup orchestration script with its status file.

## 5. Deployment and rollback

**First deployment (each step needs owner approval):**
1. Host prepared (§1): OS user for the app, Node 26, data volume for files, Cloudflare Tunnel.
2. Production environment variables set on the host from the password manager (ENVIRONMENT_VARIABLES.md); `npm run env:check:offline` passes; production keys distinct from development / Test (C4).
3. `npm ci && npm run build` on the same OS / architecture as the host; `node -e "require('sharp')"` inside `.next/standalone` (KI-056).
4. `prisma migrate deploy` against the Neon `production` branch as the owner role; `db:check` 100 %, drift 0.
5. Least-privilege roles applied (§3); the app's `DATABASE_URL` switched to `school_erp_app`.
6. Seed: roles, permissions, placeholder settings, first Super Admin (forced password change).
7. Start the service; smoke test: `/api/health`, public home, sign-in, one read per module, one private-file upload + download.
8. Schedules: daily cleanup (`CRON_SECRET`), daily alerts, backups (§4), uptime monitor (§6).

**Each release:** CI green → tag → build on the host OS → backup (§4) → `prisma migrate deploy` (migrations are expand-only: backward compatible with the running release) → switch the service to the new build folder (keep the previous one) → smoke test.

**Rollback:** switch the service back to the previous build folder (seconds). Migrations are forward-only: because every migration is expand-only, the previous build still runs on the new schema; a faulty migration is fixed by a new forward migration. Data corruption: restore from PITR (≤ 6 h) or the last dump into a new branch, verify, then repoint (owner approval).

## 6. Monitoring and alerting (free)
- Free uptime checker on `/api/health` (liveness; no database wake-ups), every 5 minutes, alert to the owner by email.
- Host service manager restarts the app on crash; logs rotated; no personal data in logs (existing logger redaction).
- `lib/usage` warnings at 80 % (Neon compute / storage, email, AI) sent to the Super Admin inbox; `db:check` storage budget monthly.
- Backup job failure → email alert. Drill: one alert of each kind reaches the owner before go-live (E3).

## 7. Security validation before go-live (C2)
Full review of auth, sessions, RBAC (`rbac:matrix` with no drift), uploads, exports, CSP / headers on the real domain, rate limits, secrets inventory, dependency audit (KI-006, KI-111); written report; no open High item.

## 8. UAT and handover (D6, E6, E7)
Scripted walkthroughs per role (13 roles) on a staging copy with synthetic data; signed checklist. Runbook: deployment, restore, key rotation, account recovery, term-start checklist; admin training notes.

## 9. Decisions for the owner
1. **Host:** school-operated server (recommended, free) or a paid VPS (cost) or Oracle Free (card).
2. **Off-site backup target:** rotated external disk (free) or a private bucket (needs the S3 driver; provider and card question).
3. **Build the S3 driver now** (useful for off-site backups and any disk-less host) or only if the host needs it.
4. Approval to apply `least_privilege_roles.sql` on the **Test** branch and run the refusal checks (§3).
5. Approval to install PostgreSQL 18 client tools for the `pg_dump` drill (KI-046).
