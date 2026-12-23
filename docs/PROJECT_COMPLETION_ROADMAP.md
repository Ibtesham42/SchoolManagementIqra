# Project completion roadmap

Created 2026-12-17 from a check of the repository, not from earlier reports alone. **Source of truth for completion (owner, 2026-12-22):** §0 is the live status and milestone log; §1 is the 2026-12-17 baseline. Each status names its evidence. This file lists **what remains** before the school can use the system in production. Phase scope and design stay in DEVELOPMENT_ROADMAP.md and the PHASE_*_PLAN files.

**Rules that apply to every item:**
- No Production access during development.
- No `.env` reading.
- Migrations, seeds, deletions and any Test database run need owner approval naming the file and the environment.
- Commit, push, merge, PR and deploy need separate owner approval.
- KI-125 rows and audit_log are preserved.
- Nothing is marked done unless its tests actually ran and passed.

---

## 0. Live status and milestone log

### 0.1 Current state (checked 2026-12-22, evening)
- **Branches** (linear, nothing lost): `main` = `feda713` → `feat/phase7b-library` = `8581345` (+9) → `feat/phase8-public-cms` = `15edb7a` (+3: Phase 8, `88240d8` exact-id cleanup, `15edb7a` Phase 9/10 groundwork). All on origin. **No PRs exist** (`gh` not installed; PR 1 link and PR 2 description prepared in the session scratchpad).
- **KI-118** open. Stages 0 and 1 ✔ (2026-12-22), **Stage 2 ✔ (2026-12-23, 71 / 71 files)**; Stage 3 (e2e) and Stage 4 (final snapshot) remain.
- **Uncommitted on `feat/phase8-public-cms`** (offline gate green, see M-9): Phase 9 M1/M2 code and migration draft, Phase 8D G3 keyboard spec, KI-118 Stage 1b / 1c tools, this file.

### 0.2 Master list — everything still open (single source of truth)
| # | Task | Status | Blocked on |
|---|---|---|---|
| 1 | KI-118 Stage 2: every integration file on Test — **done 2026-12-23, 71 / 71** | done | — |
| 2 | KI-118 Stages 3–4: every e2e spec, one at a time on Test, then the final snapshot comparison | procedure ready | **owner approval to run on Test** |
| 3 | PR 1 (`feat/phase7b-library` → `main`), CI, PHASE_7_CLOSURE_REVIEW sign-off, merge commit | body + link ready | owner opens PR (no `gh`), CI, approvals |
| 4 | PR 2 (`feat/phase8-public-cms` → `main`) after PR 1 | body ready | 3, 2 |
| 5 | Combined regression after both merges | — | 3, 4 |
| 6 | Phase 8D: G1 Lighthouse (dev dependency), G2 detail pages / enquiry form axe, G3 keyboard (spec written), G4 Firefox, G5 real devices, G6 security delta, G7 closure | plan + G3 spec | scope + `lighthouse` approval; Test e2e run |
| 7 | Phase 9 M1: migration `20261222000000_phase9_assistant` | draft + PGlite-tested | **owner SQL approval**, then apply to development / Test |
| 8 | Phase 9 M1: `/erp/assistant` admin screens (knowledge, FAQs, settings) | screens built offline 2026-12-22 (Super Admin only via chatbot.manage; nav item; typecheck/lint/deps/unit 170 files 4,066 ✔); **not run in a browser** — needs the Phase 9 migration applied | migration approval (item 3), then integration + e2e |
| 9 | Phase 9 M2: public `/assistant` page | built (offline) | 7 for any real run |
| 10 | Phase 9: chat-log purge (P9-O7 retention), analytics, CMS source (P9-O6), integration + RBAC + e2e tests, security review, closure | not started | 7; P9-O5 / O7 decisions |
| 11 | Phase 9 M4: a real AI provider adapter | interface + mock only; off by default | owner choice of provider (terms for minors, cost) |
| 12 | Phase 10: host decision (KI-007) | comparison done | **owner decision** |
| 13 | Phase 10: least-privilege roles on Test (`docs/sql/least_privilege_roles.sql`) | SQL ready | approval to apply on Test |
| 14 | Phase 10: S3-compatible driver (optional), backup orchestration script, PG18 client tools, restore drills (DB + private files) | design done; `files:restore` built | host / off-site decision; tool install approval |
| 15 | Phase 10: privacy + retention approval workflow, monitoring, security assessment, performance / accessibility, UAT, training docs, deployment + rollback + handover | planned (PHASE_10_PLAN) | host decision; school input |

### 0.3 Milestone log

- **2026-12-23 — Stage 3 run and fixes (KI-142; fixes uncommitted).** All 19 browser-test parts ran on Test: 292 passed, 12 failed; cleanup and database checks clean after every finished part. Interrupted run `20c9e5ef` left 116 synthetic rows, removed by exact id with owner approval the same day. The 12 failures are fixed offline (layout classes and one test; no logic change). **KI-118 stays open** until a full Stage 3 re-run and the Stage 4 snapshot pass.
- **2026-12-23 — Vercel preparation and demo loader (offline; uncommitted).** Host decided: Vercel only (ADR-062). Start-up database check, Blob storage driver, 4 MB limit, deployment files, reload message (KI-143) and a guarded loader with made-up data. The loader was rehearsed on an in-memory Postgres with every migration; no Neon database, Vercel account or file store was touched. Open: owner's plan choice, demo project and store, then migrations, data and one Preview deployment, each with its own approval.
- **2026-12-23 — Public website redesign (owner request; uncommitted).** Styling and layout only; no migration, permission or data change. Checked signed out at 320 / 375 / 390 / 430 / 768 / 1024 / 1440 px on development, and with synthetic content rendered outside the app. Published content, form submission and the signed-in ERP sidebar still need the Stage 3 re-run on Test.
- **2026-12-23 — Public website first, separate staff sign-in (owner request; uncommitted).** Default navigation until a CMS menu is saved; home page with links, notices, events and contact when nothing is published (replaces P8-O8); four more standard CMS pages (`principal-message`, `history-vision`, `facilities`, `staff`); `/admin/login`, `/admin` and `/admin/dashboard` (→ `/erp`). Same authentication and RBAC; no migration. Checked offline and signed out on localhost against development; editing and publishing the new pages not yet tried. The browser specs were updated for the new addresses and need a full Stage 3 re-run.
- **2026-12-23 — Stage 3 prepared offline; not started. KI-118 stays open.** All 17 browser specs reviewed; harness gaps fixed (KI-140). Runner `tests/e2e/stage3-runner.ts`: 19 units (14 specs, the page audit in 5 parts), `phase7` and `enquiries` first; rehearsed with stand-ins (clean, ordinary failure, resume, and seven unsafe cases that each stopped before the next spec). Left out with a reason: `seeded-admin` (real account), `degraded` (own server without a database, run separately). **Blocked by:** the launcher needs every migration in the branch on Test, so the Phase 9 migration must be approved and applied to Test first, then a fresh baseline taken. Phase 9 SQL reviewed: see PHASE_9_MIGRATION_REVIEW.
- **2026-12-23 — KI-118 Stage 2 DONE: all 71 integration files passed on Test, 438 tests, 0 failed, 0 skipped.** One file at a time, exact-id cleanup and a read-only snapshot after each. Run in three linked parts (15 files `stage2i`, 36 `stage2j`, 20 `stage2k`): each resume checked branch, commit, shared-code hash, test-file hashes and the database. Only `portal-accounts` and `portal-6b` changed between the parts, and both ran again. From the first snapshot to the last, 116 of 121 tables are identical; the audit log grew 17,935 → 22,282 with every earlier row unchanged; the rest are shared counters, rate-limit rows and the settings timestamp. KI-125 identical (24 users, 24 role links, 2 pages, 6 sections; sessions 0, accepted). No ledger left. No application code changed. **KI-118 stays open for Stage 3 (e2e) and Stage 4.** The unbroken pass is the release regression.
- **2026-12-23 — Stage 2 (seventh start, all 71 files) stopped at file 4, `identity-admin`: protected rows were deleted (KI-135). KI-118 stays open.** `hr-leave-setup` 9 / 9, `hr-lifecycle` 9 / 9 and `hr-staff-attendance` 9 / 9 passed with clean tables (KI-134 and KI-133 proven on Test). `identity-admin` passed 10 / 10 but its housekeeping test removed **all 51 `session` rows, including the 20 KI-125 sessions**, and 63 rate-limit rows. KI-125 users, role links, pages and sections, and all earlier audit rows are unchanged. 67 files not run. Logs `playwright/.cache/stage2h/`. Test fixed offline. **Owner decision 2026-12-23: the loss of the 20 expired synthetic sessions is accepted; no restore.**
  - *Follow-up (read-only on Test, no writes):* the other 31 sessions had also expired. Their exact owners can't be proven, because the rows are gone; every account still on Test is marked synthetic except the owner's own (last sign-in there 2026-11-26). A lookup found no stored row old enough for the 2001 test clock to reach. A unit guard now refuses any integration suite that runs the job with the real clock. **The eighth start (all 71 files) was approved the same day.** Its pre-start check found and fixed one more test that would have deleted a shared row (`phase1`, KI-136); logs `playwright/.cache/stage2i/`. Paused on purpose after 15 clean files (114 tests), before `phase1`, for the owner's KI-136 review; approved to resume the other 56 in `playwright/.cache/stage2j/`. **Resumed run stopped at file 53 of 71, `portal-accounts`** (one guardian left, KI-137; one timeout, KI-138). Result: 51 files passed clean, `portal-6b` failed 1 of 3 (test bug, KI-139), 18 not run. KI-125 and earlier audit rows unchanged. The two tests were fixed, the one row removed, and the remaining 20 files approved to resume in `playwright/.cache/stage2k/` (all 2026-12-23). **KI-118 stays open.**
- **2026-12-23 — Delivery plan approved by the owner; first batch.** Order: integration regression → Phase 7–8 browser tests and quality gate → one merge → Phase 9 → Phase 10 → demo environment. New features are frozen unless Version 1 or production safety needs them.
  - **Guardian removal DONE** (manifest SHA-256 `ef07d661…388e6b38`): exactly 3 rows, one transaction; `guardian` identical to before the leak, no other table changed, KI-125 and audit log identical (17,605). Evidence `playwright/.cache/audit-ki132/`.
  - **Runner rewritten and rehearsed with stand-ins, no database:** `tests/integration/stage2-runner.ts` (replaces the shell script). Changed content with the same row count now stops the run too. Resume needs the same branch, commit, shared-input hash, test-file hash and database baseline.
  - **Stage 2 (sixth start, resumed) stopped at `hr-lifecycle`; KI-118 stays open.** 30 results carried over with evidence, 4 files run: `guardian-links` 6 / 6 and `hr-leave-requests` 13 / 13 passed (KI-132 and KI-131 proven on Test); `hr-leave-setup` 8 / 9 (KI-134); `hr-lifecycle` 9 / 9 but its cleanup reported 2 rows it had already deleted (KI-133), so the runner stopped. No row left: every table equals the baseline except the audit log, number counters and one timestamp. 37 files not run. Logs `playwright/.cache/stage2g/`.
  - **KI-133 and KI-134 fixed offline (test tooling only).** KI-133 changes the shared cleanup helper, so earlier results no longer carry over: the next start runs all 71 files, unproven ones first. **Needs owner approval.**
- **2026-12-23 — KI-132 tooling fixed offline; the 3 leftover guardians identified read-only on Test; nothing deleted.** `guardian-links` records every guardian id it creates. The Stage 2 runner is now in the repository (`tests/integration/stage2-runner.sh`) and takes a read-only snapshot after every file, stopping on any unexplained row-count change, KI-125 change or changed earlier audit row (`stage2-table-check.ts`; unit `stage2-table-check`). Replayed on the saved snapshots, the check stops on the real 15 → 18 case. The new runner has not run against Test yet. Leftovers: exactly 3 `guardian` rows of run `glmxzmgfxw`, found by creation time and independently by the run's 3 merge audit entries, no links, 0 stops; manifest `playwright/.cache/audit-ki132/manifest-glmxzmgfxw.json`, SHA-256 `ef07d66135b2719f9e0aa2718fd2dc4828c3bca974136a08df11ce24388e6b38`. The other 15 guardians are identical to before. **Removal and the next Stage 2 start each await owner approval.**
- **2026-12-23 — Stage 2 (fifth start) stopped on purpose after file 1 of 71; KI-118 stays open.** KI-131 test dates corrected; offline gates green (unit 4,144; typecheck, lint, check:deps, audit, prisma validate, build). `academic` passed 10 / 10 and cleaned up. The new before-snapshot showed 3 more `guardian` rows than the previous one: `guardian-links` leaves them although its cleanup reports success (KI-132), so the run was stopped at the file boundary before it could add 3 more. After-snapshot: KI-125 identical, all earlier audit rows unchanged, only `audit_log` grew. Logs: `playwright/.cache/stage2f/`. KI-132 fix: see the entry above.
- **2026-12-23 — Stage 2 (fourth start) stopped at file 32 of 71; KI-118 stays open.** Owner-approved, Test only, one file at a time. 31 files passed (167 tests) and 30 of them cleaned up fully (*correction:* `guardian-links` left 3 rows, KI-132), including all 8 fee suites, so the KI-130 fix is proven on Test. `hr-leave-requests` failed 1 of 13 tests (KI-131, a wrong test expectation by code analysis) and still cleaned up; no ledger left. 39 files not run, 8 skipped by design, no after-snapshot. Logs: `playwright/.cache/stage2e/`. Test fix and restart: see the entry above.
- **2026-12-23 — Leftover run `fimxzkqq2b` removed from Test (owner-approved, manifest SHA-256 `3920f660…7091da`): DONE.** Exactly 49 rows in 18 tables, one transaction. Independent read-only snapshot afterwards: those 18 tables identical to before the run, no other table changed, KI-125 identical, audit log unchanged (16,116 rows). Evidence: `playwright/.cache/audit-fimxzkqq2b/`.
- **2026-12-23 — Stage 2 (third start) stopped at file 20 of 71; KI-118 stays open.** Owner-approved, Test only, one file at a time. 19 files passed and cleaned up by exact id (101 tests). `fees-invoices` passed its 4 tests but its cleanup stopped before deleting anything (KI-130, a test-tool defect), so the runner stopped; 51 files not run. Logs: `playwright/.cache/stage2d/`.
  - **ID check fixed offline (uncommitted):** the ledger also accepts standard lowercase UUIDs; unit `run-ledger-ids`.
  - **Read-only audit of Test (owner-approved, no writes):** the leftover run `fimxzkqq2b` is exactly 49 rows in 18 tables, 0 outside references, 0 stops; manifest `playwright/.cache/audit-fimxzkqq2b/manifest-fimxzkqq2b.json`, SHA-256 `3920f6607edb8c5b1da13ab1265f06af9f4c5663aedb6bbc12eb63f9d67091da`. Against the before-snapshot: every other row in those 18 tables identical; 99 tables unchanged; KI-125 identical; audit rows up to id 15211 unchanged, 1,051 added, all by this run's test files; `school_setting` identical except `updated_at`; 5 shared number counters advanced; 1 expiring rate-limit bucket added. Removal and restart: see the entries above.
- **2026-12-23 — Stage 2 restarted and stopped at file 1 of 71 (owner-approved, Test only).** The 2026-12-22 run had ended with its session after 3 passing files (19 tests), during `academic-exams`. Today: S-05 verified, before-snapshot taken, then `academic.test.ts` failed in setup on a Windows file-rename error in the test ledger (KI-129); 0 tests ran; its 23 rows were removed by exact id; 0 ledgers left. Not retried (owner condition). Logs: `playwright/.cache/stage2c/`. KI-118 stays open.
- **2026-12-23 — dependency alerts fixed (KI-128, uncommitted).** `papaparse` 5.7.2, `mysql2` override 3.27.0; audit gate and full offline gate pass.
- **2026-12-22 — leftover-ledger removal DONE (owner-approved, Test only).** Manifest SHA-256 `28d7e405…ff8da8` re-verified before the run; S-05 verified; one committed transaction with the Super Admin guard first; live re-plan of all 15 ledgers equal to the manifest; **616 rows removed by exact id, every per-table count equal to the manifest**; the 52 KI-125 retained ids all present after the run; ledgers archived in `integration-ledgers/removed-2026-12-22/`; 0 ledgers left. Result `playwright/.cache/ledger-leftovers-result-2026-12-22.json`. Stage 2 restarted under the owner's conditions (sequential, stop at the first failure or leftover ledger, no automatic re-run, read-only before / after snapshots).
- **2026-12-22 — leftover-ledger dry run READY (read-only, owner-approved, Test only).** S-05 verified; read-only transactions. 15 ledgers, **616 rows**, 0 stops: no KI-125 row, no double claim, 0 outside references, 0 unrecorded `<run>-` users, 0 missing ledger ids, 0 stored files. Manifest `playwright/.cache/ledger-leftovers-manifest-2026-12-22.json`, SHA-256 `28d7e4057ee6e605c6e4756bc5ed2d8885a7f78aeadc8196655f525425ff8da8`. Removal awaits owner approval of this exact manifest.
- **2026-12-22 — leftover-ledger removal tool built (offline, not run).** `tests/integration/ledger-leftovers.test.ts`, two opt-in parts behind the integration gate (S-05): `LEDGER_LEFTOVER_DRYRUN=1` (read-only transactions, asserted) plans each leftover ledger with the suites' own closure from the run's start time, runs every ownership proof, and checks KI-125, double claims, every outside foreign key, and users named `<run>-…` missing from the ledger (reported, never planned) → manifest + SHA-256; `LEDGER_LEFTOVER_REMOVE=1` deletes exactly an approved manifest in one transaction (Super Admin guard first, live re-plan must equal the manifest, post-checks, rollback on any mismatch) and archives the removed ledgers. Targets the 15 ledgers from KI-118 Stage 2 (14 fee runs, 1 `hr-accounts`). Offline gate: typecheck, lint, check:deps, unit 173 / 4,103 (cleanup guard covers the new file).
- **2026-12-22 — KI-118 Stage 2 stopped; cleanup-runner defect fixed offline (not committed).** Stage 2 (owner-approved) ran 28 of 71 integration files on Test: 20 passed cleanly; the 7 fee suites passed every test but their cleanup stopped on both attempts (six while planning: "needs a transaction-capable runner"; *correction 2026-12-23:* `fees-invoices` stopped for a different reason, "refusing a malformed id for fee_invoice", overlooked at the time — KI-130), so **nothing of those runs was deleted** and 14 ledgers stay `incomplete`; `hr-accounts` was cut off when the run was stopped (1 ledger). Cause (the six): `prismaRunner` asked `"$transaction" in prisma`, but the app client (`src/lib/db.ts`) is a Proxy with only a `get` trap, so `in` always answered false. Fix (`tests/integration/run-ledger.ts`): read the method instead (`Reflect.get` + `typeof`), bound to the client; the guard that refuses fee cleanup without a transaction is unchanged. Tests: `tests/unit/prisma-runner.test.ts` (the real `@/lib/db` client, built with a dummy address, never connected) and two PGlite cases in `integration-run-closure.test.ts` (fee receipt + allocation removed by exact id through a client in the same Proxy shape, older receipt kept, triggers back on; without a transaction the plan refuses and nothing is deleted). All three fail on the old check and pass on the fix. Offline gate: typecheck, lint, check:deps, unit **173 files / 4,102**. Next: owner-approved exact-id removal of the 15 leftover ledgers, then resume Stage 2.
- **2026-12-22 — KI-118 Stage 1c DONE (attempt 2, owner-approved, Test only).** Manifest v3 (`05790258…fc92d32`, hash matched); one committed transaction, 623 s; **1,407 rows removed by exact id, all 31 per-table counts equal to the manifest**; 1 academic session left (real `2026-27`); KI-125: all 52 retained ids present after the run (checked before commit). Fixture years 1991–2024 free again → **KI-118 Stage 2 (full regression) is unblocked** and needs owner approval to run. Evidence: `docs/KI118_STAGE1C_REVIEW.md` §0b.
- **2026-12-22 — KI-118 Stage 1b repeated (read-only, Test): manifest v3 READY.** S-05 verified; 0 stops; 44 sessions still present (attempt 1 deleted nothing); 1,407 rows (v2 + 4 opening invoices and their 4 items in runs `p6m3mxak4ona` / `p6m3mxc6kahd`, found through the new composite-key edges); 0 outside references over every foreign key. SHA-256 `05790258…fc92d32`. Review: `docs/KI118_STAGE1C_REVIEW.md` §0a.
- **2026-12-22 — KI-118 Stage 1c attempt 1: stopped safely, nothing deleted.** Owner-approved run on Test; the database refused deleting an enrollment still referenced by a `fee_invoice` through the composite key (student_id, academic_session_id) (RESTRICT) and the single transaction rolled back. Cause: the planner and outside-reference checks followed only foreign keys onto `id`; five RESTRICT keys reference `student_enrollment` by (student_id, academic_session_id). Fixed offline in `run-closure.ts` (key edges + shared `outsideReferences()` over every foreign key, used by the dry run and Stage 1c); 4 new PGlite tests incl. an exact reproduction; offline gate ✔ (unit 172 / 4,098). Manifest v2 (`188e9a69…`) is superseded. **Next:** Stage 1b dry run again (read-only, owner approval) → manifest v3 → owner review → attempt 2. Details: `docs/KI118_STAGE1C_REVIEW.md` §0.
- **2026-12-22 — Phase 10 UAT and handover documents (offline).** `docs/UAT_PLAN.md` (rules, severity, preparation on a disposable synthetic branch, scripted steps for all 13 roles plus the public site and assistant, defect log, sign-off sheet, generated menu reference per role); `docs/OPERATIONS_RUNBOOK.md` (daily check, backups, restore, deployment, rollback, accounts and Super Admin recovery, keys, term start, incidents; host-specific steps marked pending KI-007); `docs/ADMIN_TRAINING_GUIDE.md` (plain-language guide for the school office). Every route checked to exist; the riskier expected results checked against the code (last Super Admin protected; payroll / salary / certificate / leave two-person rules; marks sheet states; duplicate admission detection; UPI pay for guardians only). Stale text corrected: BACKUP_AND_RECOVERY.md and KI-047 still said there was no `files:restore` (added in `15edb7a`; flag is `--from`). Findings for the owner: no data-key re-encryption tool (rotated keys must be kept indefinitely); Super Admin break-glass recovery is not defined; the seed allow-list names only the development branch, so the first production seed needs an owner decision. **Not executed:** UAT needs a staging deployment (host decision).
- **2026-12-22 — Phase 10 least-privilege roles proven offline.** `tests/unit/least-privilege-roles.test.ts` (20 tests ✔) applies every migration to PGlite as the owner, then runs `docs/sql/least_privilege_roles.sql` as written (only the Neon database / owner names swapped). Runtime role `school_erp_app`: the file's whole verification list is refused (UPDATE/DELETE audit_log, DISABLE TRIGGER, DELETE receipts and allocations, TRUNCATE, CREATE/DROP TABLE, reading `_prisma_migrations`, ALTER ROLE); an owner control proves the refusals come from the grants. Everyday work still succeeds (audit insert with its identity sequence, insert/update/delete, FOR UPDATE, advisory locks, set_config). `school_erp_readonly` reads every table and writes none; default read-only at login. Every table is covered and later tables get the default grants. Runtime code was searched: no DDL, TRUNCATE, trigger toggling or LOCK TABLE (advisory locks only). **Still needed:** apply on the Neon Test branch and run the integration + e2e suites as `school_erp_app` (owner approval).
- **2026-12-22 — Phase 8D G2 spec written (offline).** `tests/e2e/public-details.spec.ts`: this run publishes one news item, event and notice through the ERP screens; an anonymous visitor opens each detail page from its listing at 360 / 768 / 1280 px (200, one h1, one main, rendered markup, axe serious/critical clean, no overflow, no internal error text); `/assistant` at the three widths. Cleanup: captured post ids AND this run's e2e account AND the exact run-unique titles, one transaction, rolled back on a count difference; one exact allowlist line added to the e2e DELETE guard (no pattern matching). The enquiry form at three widths was already covered (`enquiries.spec.ts`). typecheck / lint / unit ✔; **not run** (needs the approved Test e2e session).

**M-cleanup: exact-id integration cleanup (owner rule 2026-12-16; plan approved 2026-12-20)**
- *Status:* implementation complete, uncommitted, **not yet run against any database**.
- *What changed:* every integration suite records the rows it creates in a run ledger (`tests/integration/run-ledger.ts`) and removes only those rows and the rows that reference them (`run-closure.ts`: foreign keys from pg_catalog, creation time after the run started, ownership re-proved per step, children first, fail closed). Settings restores kept; Super Admin lock kept where it was used (rule 17); sequence counters removed only if absent before the run, by exact key. Seven suites that never cleaned up now do (guardian-links, notices, portal-6b, portal-6b-m2, portal-6b-m3, portal-accounts, portal-idor). The prefix-based staff-fixture remover is deleted. The static guard (`tests/unit/integration-cleanup-guard.test.ts`) checks every suite and helper; its not-yet-converted list is empty.
- *Tests executed (offline only, 2026-12-22):* lint ✔; typecheck ✔; check:deps ✔ (773 files, no cycles / layer violations); unit 166 files / 4,016 ✔, **5 consecutive clean runs** after the timeout fix below; guard + closure + cleanup unit tests 101 / 101 ✔ (closure tests on PGlite with all migrations).
- *Security / data-integrity findings (self-review 2026-12-22):*
  - Fixed: `fees-receipts` back-dated a receipt's `created_at`; it now restores it in a `finally` (a back-dated row would have stopped the cleanup).
  - Fixed: rows that only a nullable reference or nothing at all linked to the run (external transport crew, a grade scale, service-created and bulk-inserted users) were not recorded; now they are.
  - Fixed: `phase1` started its ledger inside a test and named users `user-<run>`; it now starts in beforeAll and uses `<run>-user`.
  - Checked, sound: tables without `created_at` are reached only through NOT NULL foreign keys to run rows (such a row cannot predate its parent); a row the run did not create that references a run row makes the delete fail, stopping the cleanup with the ledger kept as incomplete.
- Fixed (intermittent unit failures, 2 of 5 full runs before the fix): `enquiry-ki127` (first import of the React form page) and `migration-phase7b` (walks every file under src/ and scripts/) hit the default 5 s timeout while all cores ran test files. Both now set an explicit 30 s timeout, as other heavy unit tests already do; no assertion changed.
- *Owner decisions open:* (1) the one guard allowance for the rolled-back `TRUNCATE library_fine` refusal probe; (2) `payment-claims` using the app's `resetSubject()` (prefix of the run user's own id); (3) `library-m2` still restores the shared accession counter to its earlier value (lowers it); (4) review of the closure design itself.
- *Commits:* `88240d8` on `feat/phase8-public-cms`, pushed 2026-12-22 (owner-approved).

**M-regression: full integration + e2e regression on Test (A3, A4; closes KI-118) — procedure prepared, not started**
- *Needs:* M-cleanup committed; owner approval naming the Test branch for each stage below.
- *Stage 0 RESULT (run 2026-12-22 11:00 UTC, owner-approved, one READ ONLY transaction, S-05 verified the Test branch):* 121 tables; audit_log 13,552 rows (max id 13,693); KI-125 intact (24 users, 20 sessions, 24 role links, 2 pages, 6 sections); current session 2026-27; **45 academic sessions and 0 free fixture years for 1- and 2-session spans → Stage 2 is blocked until leftover synthetic sessions are removed (Stage 1).** Snapshot: `playwright/.cache/stage0-baseline-2026-12-22.json` (git-ignored). Run from the worktree with the process folder set to the main checkout (documented method; the main checkout stayed clean on `feda713`).
- *Stage 0, read-only (approval):* S-05 / `env:check` that the target is Test; free fixture years for 1- and 2-session spans (`fixture-year.ts`: leftover sessions from interrupted runs exhausted them in December, KI-118 cause 2); a baseline snapshot of row counts per table and of the KI-125 rows (2 `cmsp` pages, 24 `cmsp` users) — no writes.
- *Stage 1, if Stage 0 finds no free years:* an exact-id deletion manifest of the leftover synthetic sessions and their rows (as for KI-120), for owner review before anything is deleted. KI-125 rows are never in it.
- *Stage 2:* every integration file, one at a time (`vitest run tests/integration/<file>`), in a fixed order, each run logging its ledger and cleanup counts. A failure is re-run once alone; a second failure is triaged (environment vs code) before continuing. No timeout, pool or assertion changes without approval.
- *Stage 3:* every e2e spec, one at a time, through `npm run test:e2e:test` (desktop, Pixel 7, iPhone 14).
- *Stage 4:* the Stage 0 snapshot again: only the expected differences (audit rows, counters, rate-limit buckets); KI-125 identical; 0 incomplete ledgers. Result recorded here and in KNOWN_ISSUES (KI-118 closed only with this evidence).

**M-9: Phase 9 AI school assistant**
- *Status:* plan in `docs/PHASE_9_PLAN.md`. **Owner decision 2026-12-22:** public school information only; search first; optional AI with strict cost / usage controls; no private student, parent, staff or financial data (P9-O1, P9-O2). P9-O3 – P9-O7 still open.
- *Implemented offline (uncommitted, 2026-12-22):* pure answer core with no database — `src/lib/ai/provider.ts` (provider interface; `none` default; null unless a provider is named AND `AI_DAILY_REQUEST_LIMIT` > 0), `src/chatbot/answer.ts` (validate → redact → personal-question redirect → FAQ → full-text retrieval → fallback; LLM only after the cap reservation and only if it cites a retrieved passage; provider failure → search answer), `privacy.ts` (redaction of emails, phone, Aadhaar-like and PAN numbers; personal-question detection), `faq.ts`, `text.ts`.
- *Tests executed:* `tests/unit/chatbot-answer.test.ts` 15 / 15 (pipeline order, provider never called for FAQ / fallback / refusal / cap reached, grounding check, redaction, false-positive checks for general questions, isolation: `src/chatbot` imports only `lib/*` and itself); typecheck, lint, check:deps (778 files, no violations) ✔.
- *Next:* migration proposal (M1: knowledge, chunks, FAQs, chat log) for review; the Postgres full-text retriever and the public route after it is approved.

**M-10: Phase 10 production readiness — design prepared (2026-12-22, uncommitted)**
- `docs/PHASE_10_PLAN.md`: host comparison (2026 terms re-checked: Cloudflare Workers Free excluded — CPU / memory / bundle limits and native modules; Netlify needs the S3 driver and its free terms are not confirmed; Koyeb's card requirement is unclear; recommendation unchanged — school-operated server + free Cloudflare Tunnel, or a paid VPS by owner decision), encrypted private storage (local driver hardening; S3-compatible driver design without a new dependency), backup / restore schedule and drills, deployment and rollback procedure, monitoring, decisions.
- `docs/sql/least_privilege_roles.sql`: runtime role that is not the table owner (closes KI-106 once applied), append-only audit and receipts at the grant level (KI-024), read-only backup role, refusal checks to prove it on Test. Checked: the app runs no runtime DDL / TRUNCATE and never deletes receipts. **Not executed.**

- `files:restore` built offline (KI-047 tooling gap): `npm run files:restore -- --from <backup>` copies a `files:backup` folder into an EMPTY store; no database access; every blob checked against its manifest hash before anything is written; never overwrites; invalid keys refused. Unit tests: 5 new in `tests/unit/drill-env-files.test.ts` (33 / 33). The real private-file drill (KI-047) still needs a run with synthetic files.
- *Offline gate 2026-12-22 after all of the above:* typecheck ✔, lint ✔, check:deps ✔, unit **167 files / 4,037 tests ✔**. No database touched.

**M-regression Stage 1a — session inventory on Test (owner-approved, run 2026-12-22 16:53, READ ONLY)**
- S-05 verified the Test branch; one transaction, `transaction_read_only = on` asserted; output `playwright/.cache/ki118-inventory-2026-12-22.json` (git-ignored). No writes.
- **45 sessions.** Keep: `2026-27` (current, created by `admin`, 2026-11-09). The other **44 are synthetic test leftovers** from 2026-12-05 – 12-08: 37 created through the app by run accounts (`<run>-root`, audit `session.create`), 7 written directly by fixtures (run-prefixed names such as `trmxc8cjfe-2714`, no audit row). None was created by a KI-125 or human account.
- They occupy every past year 1991 – 2024 (34 sessions) plus 2028, 2033 and far-future fixture years (2516 – 2742). Direct references: 184 students (admitted session), 190 enrollments, 59 admission applications, 56 sections, 37 notices, 19 homework, 7 class subjects, 5 fee instalments, 2 fee structures, 5 transport routes, 2 fare slabs. Deeper rows (marks, attendance, invoices, payments, audit) hang off those students and sections.
- *Next (Stage 1b, needs approval):* a READ-ONLY dry run of the exact-id closure for the 44 sessions — lists every row that would be deleted, refuses anything that touches KI-125 or rows outside the closure, and writes the manifest. Stage 1c (the deletion itself, from that manifest only, in one transaction) needs a separate approval.

**M-regression Stage 1b — read-only dry run on Test (owner-approved; run 2026-12-22, v2 at 11:52 UTC)**
- Tool: `tests/integration/ki118-session-dryrun.test.ts` (opt-in, S-05 verified, every query in a READ ONLY transaction, review ledgers in memory only — `RunLedger.forReview`, never written to disk).
- Method: each of the 44 sessions proven to belong to exactly one test run (37 by their `session.create` audit actor `<run>-root`, 7 fixture rows by their run-prefixed name); per run, the suites' own closure planner rooted at that run's sessions, limited to rows created at or after its first session; every step's ownership proof executed.
- v1 verdict **STOP** (kept as `…-v1.json`): 33 planned users had no run id in their username, and 21 audit entries were by those accounts. Cause: guardian portal accounts use the guardian's phone as username. Fix: a narrow proof — accepted only when linked to a guardian planned by the SAME run, username exactly that guardian's phone, inside the test-only range `10xxxxxxxx` (real Indian mobiles start 6–9); staff-linked or unlinked users never.
- **v2 verdict READY_FOR_OWNER_REVIEW:** 33 runs, 44 sessions, **1,399 rows** in 303 exact-id delete steps, 0 column clears, 0 stored files; KI-125 rows in plan 0; rows outside the manifest referencing it 0; rows claimed by two runs 0; audit actors on planned rows: same run 1,188, same-run portal accounts 21, deleted accounts 7, anyone else 0. Never touched: audit_log, counters, rate-limit buckets, usage, settings, permissions, migrations.
- Per table: guardian 164, student 184, student_enrollment 190, student_guardian 184, user 98 (+ user_role 98, session 6, account_activation 58), admission_application 59 (+ admission_guardian 59), section 56, notification 66, notice 37 (+ target 15, read 6), homework 19, student_status_change 8, fee_payment 8 (+ allocation 2, invoice 2 + item 2, claim 1, structure 2 + item 4, instalment 5), class_subject 7, transport (route 5, stop 6, slab 2, student 2), academic_session 44.
- Manifest `playwright/.cache/ki118-stage1b-manifest-2026-12-22.json` (git-ignored), **SHA-256 `188e9a69a89cdabda047c2cb3777c6d332a8c1680ba181f59d568488ed67fa01`**.
- Stage 1c executor ready (not run): `tests/integration/ki118-session-remove.test.ts` — refuses unless the file matches the approved hash; ONE transaction; Super Admin guard lock first; per run re-plans live and stops unless the plan equals the manifest exactly; KI-125 check; ownership re-proved; counts must match; post-checks (KI-125 intact, current session unchanged, no manifest session left, total = 1,399) before commit — else full rollback. Note: synthetic receipts (fee_payment 8, allocation 2) are removed with their immutability triggers switched off inside that transaction only, as the fee suites already do.

**M-9 progress (2026-12-22, uncommitted, offline):**
- Migration draft `20261222000000_phase9_assistant` + `docs/PHASE_9_MIGRATION_REVIEW.md` (SHA in the doc): four new tables, no existing table changed (settings in `features.assistant`), no FK to ERP tables, 16 CHECKs, English full-text GIN index. Generated offline by `prisma migrate diff`; verified identical to the schema diff; applied in PGlite after every earlier migration (8 tests). `db:check` verifies it once applied; `db-tables` lists the new tables for backups. Two defects found and fixed before review: `ip_hmac` CHECK expected 64 hex but the app's HMAC is 32; models used `cuid()` / no `updatedAt` contrary to the database rules.
- `src/modules/assistant`: knowledge (draft → publish rebuilds passages in the same transaction; unpublish removes them; deactivate; delete drafts only) and FAQs (≤ 500); `chatbot.manage` + not portal on every call; row lock, version check, audit (titles / questions only). Settings save in `settings.service` (`chatbot.manage`, audited). Fixed before test: `z.coerce.boolean()` would have turned "false" into true.
- `src/chatbot/store.ts` (only DB access of the chatbot: settings, active FAQs, PUBLISHED + active passages, append-only chat log; everything cached 60 s on a data version), `public.ts` (enabled → in-memory per-IP limit → pipeline → AI cap via `lib/usage` → redacted log; never throws), public `/assistant` page (works without JavaScript; answer as plain text).
- Tests: unit `assistant-rules` 10, `chatbot-answer` 17 (incl. isolation: only store.ts touches the DB; store.ts names only assistant tables and the settings row; to_tsquery input can't carry operators), `chatbot-public` 7, `migration-phase9` 8. **Not yet:** integration / RBAC / e2e (need the migration applied), purge. Admin screens built (`e568b42`, not browser-tested). Integration suite `tests/integration/assistant.test.ts` written 2026-12-22 (RBAC over every role, knowledge lifecycle + retrieval, FAQs, public pipeline + redacted log; exact-id ledger cleanup; does not write the shared settings row): typecheck / lint / cleanup guard ✔, skips offline, **not run** — needs the Phase 9 migration on Test. Chat-log purge `src/modules/assistant/assistant.retention.ts` built 2026-12-22 (90 days by the database clock, read-only dry run, batch ≤ 5000 oldest first, guarded delete, one summary audit row), proven offline on PGlite with every migration (`assistant-log-retention` 7 tests ✔); **not scheduled** — a test fails if anything calls it — until the owner confirms P9-O7.

**M-8D progress:** `tests/e2e/public-keyboard.spec.ts` (G3: skip link, focus indicator on every Tab stop, no trap, 360 px menu by keyboard, enquiry controls named + reachable, reduced motion). Anonymous and read-only; typecheck / lint ✔; **not run** (needs the approved Test e2e session).

- *Offline gate (2026-12-22 evening, whole tree):* typecheck ✔, lint ✔, check:deps ✔ (788 files), unit **170 files / 4,066 tests ✔**.

**M-8D: Phase 8D quality gate — plan prepared (2026-12-22)**
- `docs/PHASE_8D_PLAN.md`: what axe / 360 px already covers, gaps G1–G7 (Lighthouse mobile needs the `lighthouse` dev dependency; detail pages and the enquiry form in the axe sweep; keyboard / focus; Firefox; real devices; security delta; closure review). Awaits scope approval.

**M-PR1: Phase 7 → `main`**
- *Status:* title and description prepared (they disclose KI-118 and that the full regression has not been re-run); not opened. CI not started.
- *Blocker:* the owner opens the PR (no `gh` here); merge needs CI green + owner sign-off.

---

## 1. Verified state (2026-12-17)

### 1.1 Repository
- **`main`:** `feda713` (Phases 1–6 closed, 2026-12-08). CI runs only on pushes to `main`, PRs into `main`, or a manual dispatch (`.github/workflows/ci.yml`).
- **`feat/phase7b-library`:** `8581345`, **9 commits ahead of `main`** (Phase 7A transport, KI-119, Phase 7B–7F). Pushed to origin, **not merged**.
  - CI has **not** run on it: the workflow triggers on `main` only. A PR or a manual dispatch would run it.
  - PR and CI state can't be checked from this machine (the `gh` CLI isn't installed). The owner checks on GitHub.
- **`feat/phase8-public-cms`:** worktree `.claude/worktrees/phase7a`, based on `8581345`. **All Phase 8 work is uncommitted:** 44 modified / deleted files and 41 new files or folders (2026-12-17) (CMS, public site, `/verify`, enquiries, e2e harness rework, docs).
- 18 older feature branches from Phases 3–6 remain locally (merged work). Housekeeping only.

### 1.2 Database
- **27 migrations** in `prisma/migrations` (latest `20261216000000_phase8_cms`).
- **Development and Test:** all 27 applied. Test was confirmed today by the e2e launcher's "every migration applied" check. Drift was 0 when last checked (2026-12-16).
- **Production:** nothing applied. The Neon `production` branch is empty by design.

### 1.3 Phase status

| Phase | Implemented | Tests that actually passed (latest evidence) | Open | Ready to close? |
|---|---|---|---|---|
| 0 Foundation | Architecture, ADRs, docs, CI | CI offline gate | — | **Closed** |
| 1–6 Core ERP, students, HR / payroll, academics, fees, portals | All planned features | Integration 52 files / 319 on Test (2026-12-05); e2e 75 / 0 on Test (2026-12-06); UI audit 105 screens × 3 widths (2026-12-08); owner sign-off 2026-12-08 | Shared code changed since (files, settings, documents, certificates, navigation, rate limits, e2e harness). The **full regression has not been re-run** on current code, and Phase 1–7 e2e specs haven't run with the exact-id teardown. Open design / decision KIs (§5) | **Closed** (owner); needs a regression re-run before go-live (A3, A4) |
| 7A Transport | M1–M6 | transport suites on Test; security GO | Full 56-file integration regression failed 24 / 315 on Test for **environment** reasons (KI-118, Test database latency) and has not passed since | **Closed** (owner 2026-12-09); regression pending (A3) |
| 7B–7F Library, certificates, inventory, school documents, imports | All milestones | 7B–7F integration 65 / 65, fees regression 44 / 44, Phase 7 e2e 7 / 7, reconciliation clean (2026-12-16); security GO | Not merged to `main`; CI not run on the branch; formal owner sign-off of the closure review | **Ready**, pending owner sign-off + merge (A2) |
| 8A `/verify` | Done | unit 53; integration 4 / 4; e2e `verify.spec` 12 / 12 (2026-12-16) | Uncommitted | Done (inside Phase 8) |
| 8B CMS core and ERP website screens | Done | integration `cms-pages` 5 / 5, `cms-content` 7 / 7; e2e `website.spec` 9 / 9 (2026-12-17) | Uncommitted | Done (inside Phase 8) |
| 8C-M1 / M2 Public site, listings | Done | e2e `public-site` 7 / 7, `public-listings` 6 / 6 (2026-12-17) | Uncommitted | Done (inside Phase 8) |
| 8C-M3 Enquiries | Form, inbox, alerts, audit, retention purge (not scheduled) | unit 21 + 10 (purge on PGlite); integration `enquiries` 6 / 6 on Test (2026-12-17) | e2e of the enquiry journey; Phase 8 security review; purge activation (owner); follow-up date / history (owner decision, needs a migration) | **Not yet** (B1) |
| 8D Quality gate | — | — | Lighthouse mobile ≥ 90, axe, 360 px, security review, closure review | **Not started**: scope needs owner approval (B2) |
| 9 AI school assistant | **Nothing implemented** (no `src/chatbot`, no `src/lib/ai`) | — | Whole phase | **Not started**: scope needs owner approval (B5) |
| 10 Production readiness | Partial tooling: logical backup drill and Neon PITR drill passed on development (2026-11-09); `/api/health`; cleanup cron code | — | Host, storage, least-privilege DB role, pg_dump drill, private-file drill, monitoring, domain / SSL, runbook, UAT | **Not started** (A5–A8, E) |

### 1.4 Cross-cutting findings
- **Authentication / RBAC:** one shared `/login` (ADR-045) with redirect by account kind. Parents and students use office-issued activation slips; there is no self-registration and no SMS OTP (Phase 6, reconfirmed 2026-12-17). Super Admin passes every server-side `authorize` check; audit always applies. The 13 seeded roles are checked table-driven in unit and integration suites. `npm run rbac:matrix` exists, but there is no recorded run after the Phase 8 menu / enquiry changes.
- **Public site vs ERP:** public pages read published CMS data only, through `cms.public`, and are lint / source-checked. The public site works without signing in (e2e).
- **Browsers:** e2e covers Chromium (desktop, Pixel 7) and WebKit (iPhone 14). **Firefox is not covered.**
- **Performance:** no Lighthouse measurement exists yet (KI-113: page loads ~1 s, sign-in 1.7–2.7 s from a local machine against Test).
- **Data protection:** Aadhaar / PAN / bank encrypted with HMAC lookup. Enquiries keep only an IP hash and are purged 12 months after closing (once activated). The DPDP consent and retention text is **not confirmed with the school** (KI-004).

---

## 2. Remaining work, in priority order

Size: **S** ≤ 1 day · **M** 2–4 days · **L** 1–2 weeks of focused work. "Approval" = what the owner must approve before or during the item.

### A. Critical blockers (go-live is impossible without these)

| # | Item | Phase ref. | Depends on | Acceptance criteria / evidence | Approval | Size |
|---|---|---|---|---|---|---|
| A1 | **Secure the Phase 8 work in git:** commit the uncommitted Phase 8 changes on `feat/phase8-public-cms` after the offline gate | Phase 8 | — | lint, typecheck, check:deps, unit, `next build` green on the exact tree committed; commit pushed | Commit + push | S |
| A2 | **Merge Phase 7 into `main`:** PR `feat/phase7b-library` → `main`, CI green, owner signs the Phase 7 closure review | 7A–7F | A1 is not required | CI run green on the PR (offline gate + audit); owner sign-off recorded in PHASE_7_CLOSURE_REVIEW.md | PR, merge | S |
| A3 | **Full integration regression on current code:** every integration file, one at a time, on Test, with baseline and exact-id cleanup. Close KI-118 or prove each failure is environmental, with a passing re-run | 1–8 | A1 | Every file passes (single re-runs allowed for documented KI-118 latency); before / after snapshots clean; KI-125 identical | Test runs | M |
| A4 | **Full e2e regression with the exact-id teardown:** all 14 specs, one at a time | 1–8 | A1 | All specs pass on desktop + Pixel 7 + iPhone 14 where they apply; cleanup verified per run | Test runs | M |
| A5 | **Production host decision (KI-007) and private file storage (KI-034):** a host whose terms permit institutional use; if it has no persistent disk, build the S3-compatible encrypted private-storage driver | 10 | Owner choice | Written decision + ADR; storage driver with unit + integration tests (encryption at rest, authorized download only) if needed | Host choice; any paid service is refused (ADR-016) | M–L |
| A6 | **Least-privilege database role (KI-024, KI-106):** the app connects as a role without UPDATE / DELETE on `audit_log` or receipt / allocation rows and without DDL; migrations run as the owner role | 10 | A5 | Role SQL reviewed; proven on Test that the app works and that audit / receipt tampering is refused at the database level | Exact SQL + environment | M |
| A7 | **Backup and restore proven for production:** a pg_dump / pg_restore drill with PostgreSQL 18 client tools (KI-046), a private-file backup / restore drill with real encrypted files (KI-047), restore runbook timed | 10 | A5 | Drill log rows in BACKUP_AND_RECOVERY.md with counts + checksums; RPO / RTO stated | Drill branch creation | M |
| A8 | **School-confirmed privacy texts (KI-004; Phase 6 open question 10):** the privacy notice / consent version used at portal activation, and the retention periods (enquiries 12 months is approved) | 6, 8 | School input | Text and version stored in settings; owner confirmation recorded | Owner / school | S (code) |

### B. Required functionality (approved scope not yet finished)

| # | Item | Phase ref. | Depends on | Acceptance criteria / evidence | Approval | Size |
|---|---|---|---|---|---|---|
| B1 | **Close 8C-M3:** e2e of the enquiry journey (visitor submits → officer sees the inbox alert → opens → contacted → closed → reopen) at 360 / 768 / 1280 with axe. Owner decision on follow-up date / history (keep the single note, or a reviewed migration) | 8C-M3 | — | e2e passes on Test with cleanup verified; decision recorded | Test run; migration only if chosen | S |
| B2 | **Phase 8D quality gate:** Lighthouse mobile ≥ 90 on home / listings / admissions, axe on every public page, 360 px, Phase 8 security review, PHASE_8_CLOSURE_REVIEW | 8D | B1 | Lighthouse reports saved; axe 0 serious / critical; security GO; closure review signed | **Scope approval** (not yet given) | M |
| B3 | **Activate the enquiry purge:** add it as a step of the daily cleanup cron, dry run first | 8C-M3 | B1, owner | Dry run on Test (counts only), then one approved run with before / after snapshots; summary audit row present | Separate approval per environment | S |
| B4 | **Exercise the cleanup / alert scheduler against a real database (KI-013):** `APP_URL` + `CRON_SECRET`, daily alerts (transport, library, inventory, school documents) | 7, 10 | A5 | One approved run on Test with snapshots; idempotent second run | Test run | S |
| B5 | **Phase 9, AI school assistant:** per DEVELOPMENT_ROADMAP §11. Recommended v1: no LLM (FAQ + Postgres full-text search over approved public knowledge), isolated module, lint-enforced separation | 9 | Phase 8 merged | Plan + migration review; refusal tests (ERP data, personal data, prompt injection); e2e | **Scope approval**, migration | L |
| B6 | **Owner decisions that change behaviour before go-live:** KI-072 (leave reasons visible to all approvers), KI-078 (first-marking past days without reason), KI-082 (sole payroll approver), KI-091 (no correction after results are published), KI-102 (fixed concession per installment), KI-115 (expired-document re-alerts after 90 days), KI-126 (e2e leftovers of interrupted runs) | 3–7 | — | Each decision recorded; code change + tests where the decision needs one | Owner decisions | S each |
| B7 | **"Before go-live" payroll gap:** KI-086, no payroll payment reversal | 3C | B6 | Design + review; migration if needed; integration tests | Migration | M |

### C. Security and compliance

| # | Item | Depends on | Acceptance criteria / evidence | Approval | Size |
|---|---|---|---|---|---|
| C1 | **Phase 8 security review** (security-auditor): CMS, file publication gate, `/verify`, public listings, enquiries, retention purge, e2e teardown | B1 | GO with findings fixed or accepted in KNOWN_ISSUES | — | S |
| C2 | **Pre-launch full security review** (Phase 10): auth, sessions, RBAC matrix (`rbac:matrix` no drift), uploads, exports, CSP, rate limits, secrets inventory, dependency audit (KI-006, KI-111) | A1–A6 | Written report; no open High | — | M |
| C3 | **Remaining audit items:** KI-060 (S-07 etc. per SECURITY_AUDIT_2026-11-10), KI-070 (phone number in a GET search URL) | — | Fixed or formally accepted | Migration if any | S–M |
| C4 | **Production secrets plan:** distinct keys per environment, key-version rotation procedure, password-manager inventory (BACKUP_AND_RECOVERY "Keys and secrets") | A5 | Checklist signed by the owner | Owner | S |

### D. Testing and quality assurance

| # | Item | Depends on | Acceptance criteria / evidence | Approval | Size |
|---|---|---|---|---|---|
| D1 | Regressions A3 + A4 (above) | A1 | — | Test runs | — |
| D2 | **Accessibility re-audit of every screen added since KI-031** (Phase 7 and Phase 8 ERP screens, public site): 360 / 768 / 1280, axe | A4 | LOCAL_UI_AUDIT.md updated, 0 serious / critical | Test run | M |
| D3 | **Firefox coverage:** add a Firefox project to the e2e config for the main journeys | A4 | Main journeys pass on Firefox | Test run | S |
| D4 | **Performance and Neon budget (KI-113):** measure on the chosen host; Neon compute hours / storage within free limits (`lib/usage`, FREE_TIER.md) | A5 | Measured numbers recorded; budget headroom ≥ 20 % | — | S |
| D5 | **Integration / e2e in CI (KI-030):** disposable Postgres service with synthetic data | — | CI runs integration on PRs | — | M (optional before go-live, strongly recommended for maintenance) |
| D6 | **User acceptance testing with the school:** scripted walkthroughs per role (13 roles) on a staging copy with synthetic data | E1–E3 | Signed UAT checklist; defects triaged | Owner / school | M |

### E. Deployment and operations

| # | Item | Depends on | Acceptance criteria / evidence | Approval | Size |
|---|---|---|---|---|---|
| E1 | **Staging / production environment:** the host (A5) on the standalone build, the Neon `production` branch, `prisma migrate deploy` of the committed migrations, seed of roles / permissions / first Super Admin | A2, A5, A6 | `db:check` 100 % on production; drift 0; health endpoint green | **Deployment, migrations and seed on Production: explicit approval each** | M |
| E2 | **Domain, DNS, SSL** | E1 | HTTPS only, HSTS, CSP verified on the real domain | Owner (domain registration may cost money; free-only policy) | S |
| E3 | **Monitoring and alerting (no paid services):** uptime check on `/api/health`, error logging without personal data, Neon usage warnings at 80 % (`lib/usage`) | E1 | An alert reaches the owner in a drill | — | S |
| E4 | **Scheduled jobs on the host:** cleanup cron, daily alerts, enquiry purge (once B3 is approved) | E1, B3, B4 | Jobs logged; failure alerts | Approval | S |
| E5 | **Email provider for production** (Resend Free, within `lib/usage` caps) | E1 | Invitation / reset mail delivered from the school's domain | Owner | S |
| E6 | **Go-live data:** the school's real student / staff / inventory / transport data through the 7F imports, with the Super Admin import window | E1, D6 | Import reports archived; counts reconciled with the school's records | Owner / school; real data never enters dev / Test | M |
| E7 | **Runbook and handover:** deployment, restore, key rotation, account recovery, term-start checklist (sessions, promotions, fee structures), admin training notes | E1–E6 | Documents reviewed by the owner | — | M |

### F. Optional improvements (future releases; not required for a complete v1)
- Verification codes on salary slips, report cards and fee receipts (KI-089, KI-090, KI-099).
- Advance / credit balance and refunds of valid payments (KI-097, KI-098). KI-098 becomes required if the school needs refunds at go-live (owner).
- Fees day close / cash handover (KI-100); online payment gateway (KI-101).
- Promotion undo (KI-095); re-admission of a former student (KI-057).
- Applying the date-format / locale / currency settings everywhere (KI-038).
- Cloudinary driver for public media (P8-O2); an optional LLM for the assistant (behind the daily cap).
- Payroll performance and the next payroll migration (KI-084, KI-085, KI-087).
- Deleting the merged local feature branches (housekeeping).

---

## 3. Definition of done (project)

All of these, each with recorded evidence:
1. Public website works without signing in (e2e).
2. All approved ERP modules pass their integration suites on current code (A3).
3. All 13 roles verified: `rbac:matrix` no drift + table-driven tests.
4. Student, parent, staff and administrator journeys pass e2e on Chromium, WebKit and Firefox (A4, D3).
5. CMS, `/verify` and enquiries work end to end (B1).
6. Security review GO, no open High issue (C1, C2).
7. Migrations consistent: drift 0 on every environment; DATABASE_SCHEMA.md current.
8. Backup and restore drills passed for the database and private files (A7).
9. Production host, domain, SSL, monitoring and scheduled jobs live (E1–E4).
10. Runbook and handover complete (E7).
11. School UAT signed (D6).

`next build` passing is **not** readiness.

## 4. Recommended order of milestones

1. **M-8C-close:** B1 (enquiry e2e), C1 (Phase 8 security review), A1 (commit).
2. **M-merge:** A2 (Phase 7 PR → `main`, CI), then the Phase 8 PR.
3. **M-regression:** A3 + A4 on the merged code.
4. **M-8D:** B2 (after scope approval), B3.
5. **M-decisions:** B6, B7, A8.
6. **M-infra:** A5 → A6 → A7 → E1–E5, C2, C4, D2–D4.
7. **M-9:** B5 (after scope approval).
8. **M-golive:** D6, E6, E7, final sign-off.
