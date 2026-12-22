# KI-118 Stage 1c — owner review of the deletion manifest

**Status:** **DONE** — attempt 2 with manifest v3 removed exactly 1,407 rows on Test (§0b). Attempt 1 with v2 stopped safely (§0). Sections 1–8 below describe v2; every rule in them applies to v3 unchanged, and §0a lists the only differences.

## 0. Attempt 1 result (2026-12-22, owner-approved run)
- Ran the executor on the Test branch (S-05 verified) with the manifest below (SHA-256 matched). After ~9 minutes the database refused one delete: `update or delete on table "student_enrollment" violates RESTRICT setting of foreign key constraint "fee_invoice_student_id_academic_session_id_fkey" on table "fee_invoice"`. The error aborted the single transaction, so **every change was rolled back** (including the receipt-trigger switch). Exit code 1. Not yet independently re-read (no database access was approved for that); the next read-only dry run will confirm the 44 sessions are still present.
- **Cause:** five foreign keys reference `student_enrollment` by `(student_id, academic_session_id)` instead of its `id` (fee_invoice, student_fee_charge, student_concession, student_transport, certificate — all ON DELETE RESTRICT). The planner and both outside-reference checks followed only keys onto `id`, so at least one invoice linked that way was neither planned nor reported. Because all five are RESTRICT, the gap could only ever make the delete fail, never change rows silently.
- **Fix (offline, 2026-12-22):** the planner now follows those keys (joined on every column pair; only rows created after the run started), proves ownership through the same join, and one shared `outsideReferences()` checks EVERY foreign key on all its columns, used by both the dry run and Stage 1c. Offline proof: 4 new PGlite tests (`integration-run-closure`), including an exact reproduction; unit 172 files / 4,098 tests ✔.
- **Next:** repeat Stage 1b (read-only) → manifest v3 with its own SHA-256 → owner review → Stage 1c attempt 2.

## 0b. Attempt 2 result (2026-12-22 19:40–19:50 local, owner-approved, Test only)
- Executor `tests/integration/ki118-session-remove.test.ts` at `0de9153`, manifest v3 (SHA-256 matched `0579025832eaa5ceec59e12c98b6b010c4dd8a8af22b09d968b6195cffc92d32`), S-05 verified; one transaction, committed. Exit 0, 623 s.
- **Removed 1,407 rows by exact id; all 31 per-table counts equal the manifest** (0 mismatches). Sessions left: **1** (the real current session `2026-27`). KI-125: the 52 retained ids read before the run are all present afterwards (checked inside the transaction before commit). Every run re-planned live and matched v3 before the first delete; 0 outside references.
- Result file: `playwright/.cache/ki118-stage1c-result-2026-12-22-attempt2.json`; log `playwright/.cache/ki118-stage1c-attempt2.log` (both git-ignored, no secrets).
- Effect: the fixture years 1991–2024 are free again, which unblocks KI-118 Stage 2 (the full regression).

## 0a. Manifest v3 (read-only dry run, 2026-12-22 19:11–19:29 local, code `3eedf65`)
- **File:** `playwright/.cache/ki118-stage1b-manifest-2026-12-22-v3.json` (git-ignored). **SHA-256 `0579025832eaa5ceec59e12c98b6b010c4dd8a8af22b09d968b6195cffc92d32`.**
- **Verdict:** `READY_FOR_OWNER_REVIEW`, 0 stop reasons (so 0 KI-125 rows, no run overlap, every user proven, no outside reference).
- **Attempt 1 deleted nothing:** all 44 sessions and their rows are still present (same 33 runs, same per-table counts as v2 apart from the additions below).
- **Total 1,407 rows** (v2: 1,399). Differences: `fee_invoice` 2 → **6**, `fee_invoice_item` 2 → **6** — two opening invoices (with one item each) in run `p6m3mxak4ona` (session 2015-16) and two in `p6m3mxc6kahd` (2020-21), linked to those runs' enrollments only by (student, session) — the rows attempt 1 tripped over. In both runs each item is deleted before its invoice and each invoice before the enrollment.
- **Outside references:** 0, now checked over **every** foreign key on all its columns (the v2 check covered only keys onto `id`).
- Unchanged: 8 synthetic receipts (handling §4), 0 column clears, 0 stored files, audit actors same-run 1,188 / same-run portal 21 / deleted accounts 7 / other 0; never touched: audit_log, sequence_counter, rate_limit_bucket, usage_counter, school_setting, permission, _prisma_migrations.
- **Run command for attempt 2:** as §8 with `KI118_MANIFEST=<the v3 file>` and `KI118_MANIFEST_SHA256=0579025832eaa5ceec59e12c98b6b010c4dd8a8af22b09d968b6195cffc92d32`.
 Prepared offline from the Stage 1b manifest file and the migration SQL in the repository; no database was contacted for this review.

## 1. What is being approved
- **Manifest:** `playwright/.cache/ki118-stage1b-manifest-2026-12-22.json` (git-ignored: it holds Test row ids).
- **SHA-256:** `188e9a69a89cdabda047c2cb3777c6d332a8c1680ba181f59d568488ed67fa01` — re-verified 2026-12-22 after the dry run; the executor refuses to run unless the file matches this hash byte for byte.
- **Produced by:** the read-only Stage 1b dry run on the Test branch (S-05 verified), 2026-12-22 11:52 UTC, verdict `READY_FOR_OWNER_REVIEW`, 0 stop reasons.
- **Scope:** the 44 leftover synthetic academic sessions from interrupted test runs (5–8 December 2026), and every row that hangs off them: **1,399 rows, 33 runs, 303 exact-id delete steps, 0 column updates, 0 stored files.** 1,399 unique keys, no key listed twice.
- **Kept:** the real session `2026-27` (current, created by `admin`).

## 2. Table-by-table deletion counts
| Table | Rows | Key | Notes |
|---|---:|---|---|
| academic_session | 44 | id | 34 past years 1991–2024, 2028, 2033, 8 far-future fixture years |
| student | 184 | id | synthetic students admitted into those sessions |
| student_enrollment | 190 | id | |
| student_guardian | 184 | (student_id, guardian_id) | link rows |
| guardian | 164 | id | only guardians created by the same run (upward rule) |
| student_status_change | 8 | id | |
| student_transport | 2 | id | |
| admission_application | 59 | id | |
| admission_guardian | 59 | id | |
| section | 56 | id | |
| class_subject | 7 | id | |
| homework | 19 | id | |
| notice | 37 | id | |
| notice_target | 15 | id | |
| notice_read | 6 | (notice_id, user_id) | |
| notification | 66 | id | |
| user | 98 | id | 65 run-prefixed test accounts + 33 guardian portal accounts (proof in §6) |
| user_role | 98 | (user_id, role_id) | |
| session (login) | 6 | id | |
| account_activation | 58 | id | |
| fee_structure | 2 | id | |
| fee_structure_item | 4 | id | |
| fee_installment | 5 | id | |
| fee_invoice | 2 | id | |
| fee_invoice_item | 2 | id | |
| **fee_payment (receipts)** | **8** | id | locked rows — see §4 |
| fee_payment_allocation | 2 | (payment_id, …) pair | locked rows — see §4 |
| fee_payment_claim | 1 | id | |
| transport_route | 5 | id | |
| transport_stop | 6 | id | |
| transport_fare_slab | 2 | id | |
| **Total** | **1,399** | | |

Largest runs: `apmxez4zhb` (session 2740-41) 228 rows; `pamxajo063`, `pamxal45rz`, `pamxc6lap7` 74 each; `glmxajua0k` 71. Every run's own total adds up to 1,399.

## 3. Foreign keys and deletion order
- **Order:** children before parents, computed from the foreign keys in the live schema (pg_catalog) and re-computed live by the executor. Across all runs the table order is:
  `admission_guardian → student_enrollment → student_guardian → admission_application → guardian → section → student → academic_session → fee_installment → account_activation → user_role → user → student_status_change → notice_read → notice_target → notification → notice → session → homework → class_subject → fee_payment → fee_payment_allocation → fee_payment_claim → fee_structure_item → fee_invoice_item → fee_invoice → fee_structure → student_transport → transport_stop → transport_fare_slab → transport_route`
  (each run uses the subset it has, in a valid order for its own rows; e.g. in run `pcmxak9q6u`: allocation → claim → structure item → invoice item → invoice → receipt → instalment → structure → enrollment → user → student). Self-referencing rows would go leaf-first; this manifest has none. No cycle needed breaking (0 column clears).
- **Foreign keys pointing at manifest tables** (from the migration history, last definition of each): 168 — 86 RESTRICT / NO ACTION, 72 SET NULL, 10 CASCADE.
  - **Between manifest tables** (69): 43 RESTRICT, 17 SET NULL, 9 CASCADE (`session`, `user_role`, `notification`, `account_activation`, `notice_read` → user; `admission_guardian` → admission_application; `fee_structure_item` → fee_structure; `notice_target`, `notice_read` → notice). Because every child is deleted before its parent, these cascades and set-nulls fire on **zero** rows.
  - **From tables outside the manifest** (99, e.g. attendance, marks, certificates, library loans → RESTRICT; actor columns such as `created_by_id` → SET NULL; `password_reset_token.user_id` → CASCADE). The dry run found **0** outside rows referencing any manifest row.

## 4. The eight locked synthetic receipts
- **Which:** 8 `fee_payment` rows in 3 runs — `p6m3mxak4ona` (session 2015-16) 3, `p6m3mxc6kahd` (2020-21) 3, `pcmxak9q6u` (session `pcmxak9q6u-now`) 2 — plus that last run's 2 `fee_payment_allocation` rows and 1 `fee_payment_claim`. All belong to synthetic students of those runs; no real money.
- **Why they are locked:** migration `20261124000000_phase5a_fees` installs `fee_payment_immutable` and `fee_payment_allocation_immutable` (BEFORE UPDATE OR DELETE). Their functions raise `fee_payment rows are never deleted` / `fee_payment_allocation rows are never deleted` on any DELETE.
- **How the executor removes them (unchanged from the fee suites):** inside the single Stage 1c transaction only — `ALTER TABLE fee_payment DISABLE TRIGGER fee_payment_immutable` → `DELETE … WHERE id = ANY(<the exact ids, ownership just re-proved>)` → `ENABLE TRIGGER`; the same for allocations. Allocations and the claim are deleted before their receipts.
- **Effects:** the trigger switch is part of the transaction: if anything fails, the rollback also restores the triggers. While the transaction is open, other writes to those two tables on Test wait (lock). It needs the table-owner role (Test's current role); under the Phase 10 least-privilege app role this would be impossible, by design. The receipts' sequence counters are **not** lowered (counters are never touched).

## 5. Triggers and cascades — confirmation
- The only triggers on manifest tables are the two receipt guards (§4). `audit_log` has its append-only triggers, but no manifest step touches `audit_log`.
- `audit_log.actor_id` has **no foreign key** to `user`: deleting test accounts leaves their audit rows exactly as they are (the actor id simply no longer resolves — already true for 7 entries).
- **Gap found and fixed during this review (uncommitted):** the executor originally only compared the live plan with the manifest. If an outside row had started to reference a manifest row since the dry run, a SET NULL or CASCADE key would have changed rows outside the manifest silently. The executor now plans **all** runs first and repeats the dry run's outside-reference check over every foreign key, inside the transaction, **before the first delete**; any outside reference — whatever its ON DELETE rule — stops everything (typecheck / lint / cleanup guard ✔).

## 6. What stays untouched — confirmation
- **KI-125:** 0 KI-125 rows in the plan (dry run); the executor reads the KI-125 ids first, refuses any overlap, and before committing checks that every KI-125 row is still present.
- **The real session `2026-27`:** not in the manifest; the executor refuses any run naming the current session and checks before commit that `current_academic_session_id` is unchanged. `school_setting` → academic_session is RESTRICT, so it could not be deleted anyway.
- **Never planned:** `audit_log`, `sequence_counter`, `rate_limit_bucket`, `usage_counter`, `school_setting`, `permission`, `_prisma_migrations`.
- **Ownership:** 37 sessions by their `session.create` audit actor `<run>-root`, 7 by their run-prefixed fixture names; 65 users carry their run id; the 33 others are guardian portal accounts proven by link to a guardian of the same run, username exactly that guardian's phone, in the test-only range `10xxxxxxxx`. Audit actors on planned rows: same run 1,188, same-run portal accounts 21, deleted accounts 7, **anyone else 0**.
- **Not removed:** run-owned rows that do not hang off these sessions (e.g. each run's `<run>-root` account, classes, employees) stay; they block nothing and are out of this scope.

## 7. Backup and recovery
- **All-or-nothing:** one transaction; any check failing (hash, live plan ≠ manifest, KI-125, outside reference, ownership, a count) rolls back everything, including the trigger switch.
- **Point-in-time restore:** the Test branch can be restored by Neon to a moment before Stage 1c within its history window (Free plan: 6 hours). That restores the whole branch (anything else written to Test in that window is reverted too) and is an owner action.
- **Optional frozen copy (recommended, owner action):** create a Neon child branch of Test just before Stage 1c (free; counts against the branch limit) and delete it once Stage 4 passes. A `pg_dump` is not available yet (PostgreSQL 18 client tools not installed, KI-046).
- **The manifest is not a backup:** it lists keys, not row contents. The rows are synthetic test leftovers; nothing of the school's is lost.
- **Evidence after the run:** the executor writes a result file (removed per table, total, sessions left, KI-125 count, manifest hash); Stage 4 compares with the Stage 0 snapshot.

## 8. Run command (only after approval)
From the main checkout, with the worktree's vitest (same method as Stages 0–1b): `KI118_REMOVE=1`, `KI118_MANIFEST=<the file>`, `KI118_MANIFEST_SHA256=188e9a69a89cdabda047c2cb3777c6d332a8c1680ba181f59d568488ed67fa01`, `KI118_OUT=<result file>`, test file `tests/integration/ki118-session-remove.test.ts`.
