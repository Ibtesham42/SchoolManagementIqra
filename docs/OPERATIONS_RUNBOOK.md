# Operations runbook

**Status:** DRAFT for owner approval (2026-12-22). For the people who run the installation (the school's IT person and the Super Admin). Commands and routes named here exist in the code on `feat/phase8-public-cms`. Hosting is **not decided yet** (KI-007, PHASE_10_PLAN §1, owner decision): steps marked *[host]* are completed once the host is chosen.

Golden rules: never paste a secret or connection string into chat, tickets, documents or Git; every change to production (deploy, migration, seed, secret, DNS, restore) needs the owner's explicit approval; take a backup before any change you can't undo.

## 1. Who does what
| Task | Who | How often |
|---|---|---|
| Daily health check (§2) | IT person | Daily, 5 minutes |
| Backups (§3) | IT person | Nightly (automatic) + weekly copy off-site |
| Restore drill (§4) | IT person + Super Admin | Each term |
| Deployment (§5), rollback (§6) | IT person, owner approves | Per release |
| Accounts and access (§7) | Super Admin | As needed |
| Keys (§8) | Owner | On compromise or yearly review |
| Term start (§9) | Super Admin + Principal + Accountant | Each session / term |

## 2. Daily health check
1. Open the public website and `/login`: both load in under a few seconds.
2. Super Admin `/erp/inbox`: read usage warnings (sent at 80 % of a free-tier limit: Neon compute/storage, e-mail, AI).
3. The daily cron ran: the host's scheduler log shows `POST /api/cron/cleanup` returned `status: "ok"` with `deleted` and `alerts` counts *[host]*. A `503` or an alert step shown as `"failed"` → check the application log for the step name (no personal data is logged).
4. Monthly: `npm run db:check` (connection, migrations, tables, storage budget) with the read-only role.

## 3. Backups
**Database:** Neon point-in-time history (Free plan: 6 hours) is **not** a backup. A nightly logical backup is required (`backup:drill --out`, encrypted `.scbak`, passphrase in the password manager) *[host: needs PostgreSQL 18 client tools, KI-046]*.
**Private files:** `npm run files:backup -- --dest <folder>` then `npm run files:verify -- --dest <folder>` (0 problems). Private files stay encrypted in the backup.
**Order:** database first, files immediately after, in a quiet window (BACKUP_AND_RECOVERY.md → "not atomic").
**Off-site:** copy the newest backup set weekly to the off-site target (owner decision: external disk or private bucket). Keep: 7 daily, 4 weekly, 12 monthly.
**Never** store keys or the backup passphrase next to a backup.

## 4. Restore (real incident or the termly drill)
Follow BACKUP_AND_RECOVERY.md → "Recovery sequence". In short:
1. Restore the database into a **new** branch or empty database (never over production without the owner).
2. Put the keys back from the password manager — same values **and** version numbers; `npm run env:check:offline`.
3. `npm run files:restore -- --from <absolute backup folder>` into an **empty** storage folder (it refuses a folder that already has files and checks every file before writing).
4. `npm run files:verify` → 0 problems; sign in; open a few documents, a receipt and a salary slip.
5. Drill only: record date, duration and problems in BACKUP_AND_RECOVERY.md → "Drill log", then delete the drill branch.

## 5. Deployment (each release)
Prerequisites: the release commit is on `main`, CI is green, the owner has approved the release and any migration SQL.
1. **Backup** (§3) and note the current release commit (for rollback).
2. **Migrations** (only if the release has any): `npm run db:deploy` with the **owner** role (`DIRECT_URL`); never the app role. Check `npm run db:status` afterwards.
3. **Build and start** *[host]*: `npm ci` (install scripts limited by `allowScripts`), `npm run build`, start the standalone server under the service manager with the production environment. `npm run env:check` must pass before start.
4. **Smoke test** (5 minutes): `/`, `/login`, sign in as Super Admin, `/erp`, open a student, a receipt PDF, `/verify` with a known code, `/assistant` (if on).
5. Record the deployed commit and time in the release log.

## 6. Rollback
- **App only (no migration in the release):** redeploy the previous release commit (§5 step 3) and smoke-test.
- **Release with a migration:** migrations are written additive-first; the previous app version usually runs on the new schema — redeploy it. If not, each migration file carries its rollback as a comment at the top (all except the two founding migrations, `20261108000000_init` and `20261109000000_phase2a_files_documents_settings`, which are not rolled back — restore instead): run it only with the owner's approval, after a backup.
- **Data damaged:** stop writes (maintenance), restore to a new branch from point-in-time (within 6 h) or the last backup (§4), verify, then switch the app's connection — owner approval.

## 7. Accounts and access
- **Forgotten password (staff, parents):** "Forgot password" on `/login` (e-mail, when e-mail is configured), or the Super Admin / School Admin opens `/erp/users/[id]` → **Reset password** (one-time password shown once, forced change at next sign-in).
- **Parent accounts:** created and re-issued at `/erp/students/portal-accounts` (activation slip).
- **Someone leaves:** `/erp/users/[id]` → **Deactivate account** the same day (their sessions end). Staff records are kept (soft delete).
- **Super Admin lost:** the last active Super Admin can't be deactivated or lose the role, so keep **two** Super Admin accounts for two different trusted people. If both are unusable, recovery needs the owner and database access — the seed creates a Super Admin only when none is active (break-glass procedure: owner decision, do not improvise).
- **Suspected compromise of an account:** deactivate it, reset its password, review `/erp/users/[id]` activity and the audit log, then re-enable.

## 8. Keys
Keys and where they live: BACKUP_AND_RECOVERY.md → "Keys and secrets needed for recovery" (password manager, two trusted administrators, never in backups or files).
- **`SESSION_SECRET`:** can be replaced at any time; everyone is signed out.
- **`DATA_ENCRYPTION_KEY`:** rotation = new key + `DATA_ENCRYPTION_KEY_VERSION` + 1, old key kept as `DATA_ENCRYPTION_KEY_V<old>`. New data uses the new key; old data keeps decrypting with the old one. **There is no re-encryption tool yet**, so rotated-out keys must be kept for as long as any data written under them exists (effectively forever). Rotate only on suspected compromise and with the owner.
- **`DOCUMENT_VERIFICATION_KEY`:** rotate the same way (`DOCUMENT_VERIFICATION_KEY_V<n>`); keep old versions or documents issued under them stop verifying.
- **`DATA_HMAC_KEY`:** do not rotate (duplicate detection would stop matching).
- After any change: `npm run env:check`, restart, smoke test (§5 step 4).

## 9. Term and session start checklist
1. `/erp/settings/sessions`: create the new academic session (dates) — do not switch "current" yet.
2. `/erp/academic/classes`, `/erp/academic/sections`, `/erp/academic/class-subjects`, `/erp/academic/allocations` for the new session.
3. `/erp/academic/promotion` on the old session: decide and confirm promotions (Principal).
4. `/erp/fees/structures`, `/erp/fees/schedule` for the new session (Accountant); `/erp/fees/opening-balances` for carried dues.
5. `/erp/transport/rollover` (Transport Manager).
6. Set the new session **current** in `/erp/settings/sessions` (Super Admin), on the agreed day.
7. `/erp/students/registration/[sectionId]`: roll-number preview → finalise per section once admissions settle.
8. `/erp/academic/timetable/periods` and `/erp/academic/timetable`; `/erp/academic/calendar`; `/erp/hr/holidays`.
9. Website: update `/admissions` page content and publish notices.
10. Take a backup (§3) after the switch.

## 10. Incidents
| Symptom | First steps |
|---|---|
| Site down | Host status *[host]*; service manager status; restart; check the last deploy |
| "The system is busy. Please try again in a moment." | Usually Neon compute waking or a long lock; retry after a minute; if persistent, check `/erp/inbox` usage warnings |
| Free-tier limit reached | Usage warning in the inbox; AI answers stop by themselves at the daily cap (search answers continue); e-mail falls back per configuration |
| Wrong data / suspected breach | Do not delete anything; note the time; deactivate affected accounts; tell the owner; the audit log is append-only and is the evidence |
