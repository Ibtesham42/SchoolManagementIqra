# Phase 7 — Closure review (7B–7F)

**Date:** 2026-12-15 · **Branch:** `feat/phase7b-library` (worktree `phase7a`, base `dd6479c`, uncommitted, never pushed)
**Scope:** PHASE_7_PLAN.md §6 milestones 7B–7F and the §13 completion criteria. 7A Transport was closed separately (owner, 2026-12-09). 7C-M4 (public `/verify`) moved to Phase 8 (D5); 7G is optional and not required (§13.8).

## Verdict

**Closure review complete 2026-12-16 — GO for owner sign-off (commit, push, CI).** Every §13 criterion is met except CI, which runs when the branch is pushed (owner approval). On Test: 7B–7F integration **65 / 65** (ten files, one at a time), fees regression **44 / 44** (eight files), Phase 7 e2e **7 / 7** (360 / 768 / 1280, axe clean), simulated-term reconciliation clean; KI-120 leftovers deleted with owner approval; `rbac:matrix` no drift. Offline gate green. Open environment issue: KI-118 (Test latency — the full all-suite regression is still run file by file). Earlier status lines follow.

*Update 2026-12-16 (morning) — migrations applied, integration 64 / 65, e2e open.*

*Original verdict (2026-12-15):* code-complete offline — not closable while no 7B–7F migration was applied.

## Offline evidence (executed 2026-12-15, worktree)

**Re-run 2026-12-16 after all closure changes:** lint ✓, typecheck ✓, check:deps ✓ (no cycles, no layer violations), unit **150 files / 3,730** ✓, `next build` ✓ (no static routes).

| Check | Result |
|---|---|
| `npm run lint` | ✓ clean |
| `npm run typecheck` | ✓ clean |
| `npm run check:deps` | ✓ no cycles, no layer violations |
| `npm run test:unit` | ✓ **149 files / 3,728 tests** |
| `next build` (offline placeholder DB URL) | ✓ every route dynamic (ƒ), incl. all new `/erp/*/import`, `/erp/reports`, template and export routes |
| Integration (`npm run test:integration`) | **Not run** — required migrations not applied (owner instruction) |
| E2E (Playwright) | **Not run** for 7B–7F; no 7B–7F specs written yet (only `transport.spec.ts`, 7A) |

## Milestones

| Milestone | Built | Security review | Integration on Test | Notes |
|---|---|---|---|---|
| 7B-M1…M5 Library | ✓ | GO (fines → fees) | ✗ (suites `library-m2`, `library-m3`, `library-db-guards` written) | Migrations `…7b_library_charge_source` + `…7b_library` **approved for Development**, blocked by `env:check` (owner adds `PRIVATE_STORAGE_LOCAL_DIR` to `.env`) |
| 7C-M1…M3 Certificates | ✓ | GO (serials, maker-checker) | ✗ (`certificates-m2` written) | Migration G **under SQL review**. 7C-M4 → Phase 8 |
| 7C-M5 verification | ✗ | — | ✗ | Needs migration G |
| 7D-M1…M3 Inventory & assets | ✓ | GO | ✗ (`inventory-m2` written) | Migration H **under SQL review** |
| 7D-M4 reports + verification | reports ✓ | GO | ✗ | |
| 7E-M1…M3 School documents, events | ✓ | GO | ✗ (`schooldocs-events` written) | Migration I **under SQL review** |
| 7F-M1 Student import + Super Admin window | ✓ | Import: conditional GO → M2 resolved by owner decision; window: NO-GO → fixed → **GO** | ✗ (`student-import` written) | Migration `…7f_student_import_window` **awaiting SQL approval** (sha256 `d662bb5e…55de36`) |
| 7F-M2 Staff import | ✓ | GO (fixed) | ✗ (`employee-import` written) | No migration |
| 7F-M3 Operational imports | ✓ (library catalogue from 7B-M2; inventory opening stock + asset register; transport allocations) | GO (M1 + Lows fixed) | ✗ (`inventory-import`, `transport-import` written) | No migration. Closure fix below |
| 7F-M4 Export gate audit, reports hub, certificate CSV | ✓ | GO (Lows fixed) | — (unit source-scan + RBAC) | |
| 7F-M5 Phase 7 verification, closure | this document | — | ✗ | |

### Found and fixed during this review
- **Library catalogue import — legacy accession cap.** The 7B import raised the shared accession counter from any legacy number that followed the format; a typo (e.g. `ACC/1999999999`) would have pushed the counter near the int4 limit and blocked every later copy. It now refuses serials above `LEGACY_SEQ_MAX` (999,999) — a row problem in the preview and refused again at confirm — the same rule review 7F-M2 M1 set for students, staff and asset tags. New guard test `tests/unit/legacy-serial-cap.test.ts` covers all four counter-raising imports.
- **DEVELOPMENT_PROGRESS** still said "7F: no migration" and listed 7F-M3 as pending; corrected.

## Integration on Test (2026-12-16, one file at a time)

| Suite | Result | Fixed on the way |
|---|---|---|
| library-db-guards | 7 / 7 | — |
| library-m2 | 8 / 8 | **Code:** `SELECT pg_advisory_xact_lock(…)` returns `void`, which `$queryRaw` can't deserialize → every import confirm failed. Now `SELECT 1 AS locked FROM pg_advisory_xact_lock(…)` in all import services |
| library-m3 | 12 / 12 | **Code:** desk / fine transactions re-sync fee charges and took 17–19 s on Test (> 15 s default) → explicit 30 s budget (fee collection uses 20 s). **Test:** audit time field is `at` |
| certificates-m2 | **6 / 6** (after KI-120 cleanup; 07:53 UTC, 140.5 s) | **Test:** cleanup nulled `duplicate_of_id` on DUPLICATE rows (CHECK) → deletes leaves first; parallel-issue failures now print reasons. afterAll restores only the settings it read (KI-124) |
| inventory-m2 | 7 / 7 | **Test:** a shortage is a `ValidationError` on Quantity by design; School Admin holds `settings.manage` (owner decision 2026-11-09) so it may change the tag format |
| schooldocs-events | 4 / 4 | — |
| student-import (incl. Super Admin window) | 8 / 8 | **Code:** the reader counted the header in the 500-row limit (a "500-row" file was refused) → `maxRows` = data rows, boundary unit test. **Test:** past admission date; three 200-seat sections (CAPACITY_MAX) |
| employee-import | 3 / 3 | — |
| inventory-import | 3 / 3 | **Code:** custodian lookup is case-insensitive (stored codes aren't forced to upper case). **Test:** `actorId` |
| transport-import | 3 / 3 | — |

Regression after the shared changes: `library-m2` 8 / 8 again; `academic-exams` (marks import) 2 / 5 — transaction timeouts and 60 s test timeouts on Test (KI-118 latency; no failure touches the file reader). Offline gate after the fixes: lint ✓, typecheck ✓, check:deps ✓, unit 150 files / 3,730 ✓.

## §13 completion criteria

| # | Criterion | Status |
|---|---|---|
| 1 | Every 7A–7F integration suite green on Test, incl. the four roadmap tests (stock invariants, route capacity, certificate serials, export redaction) and fees regression | **Met 2026-12-16.** 7A green (2026-12-09). 7B–7F **65 / 65** on Test (certificate serials incl. 20 parallel issues ✓, stock invariants ✓, library fines into fees ✓, export redaction = the 7F-M4 gate audit `tests/unit/export-gate-audit.test.ts` (source scan of every export route + `authorizeExport` + Transport Manager limit; unit suite, passing) — PHASE_7_PLAN §12.4 defines it as that audit plus per-module CSV column whitelists). Fees regression **44 / 44** (setup 5, invoices 4, collection 7, receipts 10, concessions 3, opening 6, reconciliation 4, reports 5). Re-run after the KI-124 test fix: schooldocs-events 4 / 4, settings-files 8 / 8, library-m3 12 / 12, phase7-reconciliation 1 / 1. KI-118: suites run one file at a time |
| 2 | E2E journeys at 360 / 768 / 1280, axe clean | **Met 2026-12-16 (owner-approved run on Test).** `tests/e2e/phase7.spec.ts` via `scripts/e2e-test.ts` (production build, Test identity verified read-only): **7 / 7 passed** in 5.0 min — library issue → return 3 days late → ₹6.00 fine on the fines register and the fees charges page; Bonafide prepare → issue → PDF download; TC prepared by the second Super Admin, clearance warning (transport) acknowledged and issued by the first; stock receive 20 / issue 5 → 15; asset disposal proposed / approved by different people; school-document upload → expiry list; student import (window by one Super Admin, check + import of 2 by another, window closed). axe (serious / critical) and overflow clean at 360 / 768 / 1280; settings restored by afterAll; teardown leftover check **0 rows**. Earlier attempts the same day: a fixture type error (setup rolled back, 0 leftovers), then 4 / 7 with three test-side selector bugs (fixed; no app change). Not covered: the school-document **inbox alert** (daily cron step also runs the system clean-up — `E2E_RUN_DAILY_ALERTS=1`, owner approval) |
| 3 | RBAC matrix regenerated; catalog sync applied to development and Test with approval | **Met.** `npm run rbac:matrix` 2026-12-16: no drift from `docs/RBAC_MATRIX.md`; catalog synced 2026-12-06 (7A-M1) |
| 4 | Security reviews at every §11 gate | **Met** for 7B–7F (all GO after fixes). 7C-M4 gate moves with `/verify` to Phase 8. **Closure-change review 2026-12-16: GO** (0 Critical / High / Medium, 5 Low). Fixed before commit: **L1** phase7.spec restores a switched setting only if it still holds the value the run set (`tests/e2e/phase7-settings-plan.ts`, unit test 5 / 5); **L2** e2e school-document removal also requires an e2e uploader; **L4** the KI-120 dry run prints counts only. Accepted: **L3** (KI-120 cleanup without row locks — executed once, theoretical) and **L5** (dormant, self-refusing cleanup script kept as the audit trail) |
| 5 | Transport-charge and fines reconciliation clean after a simulated term on Test | **Met 2026-12-16.** No fines reconciliation existed: three read-only checks added to the fee reconciliation run (`library-charges`, `library-fines-charged`, `library-invoice-lines`; samples are accession numbers + date or invoice numbers, no names). New `tests/integration/phase7-reconciliation.test.ts` on Test **1 / 1**: transport allocations + two late returns posted to fees, Q1 invoiced, a partial payment, an invoice cancel (the fine's charge returns to Q1, never doubled) and re-issue → `transportReconciliation` no rows, library checks clean; a charge removed by hand is caught and clears when restored |
| 6 | lint, typecheck, check:deps, test pass; CI green | **Offline: met 2026-12-16** (gate re-run after all closure changes — see Offline evidence). **CI: runs on push** — branch not pushed (owner approval) |
| 7 | Docs updated | **Met 2026-12-16.** DEVELOPMENT_PROGRESS, CHANGELOG, API_DOCUMENTATION, DATABASE_SCHEMA, SYSTEM_ARCHITECTURE, MIGRATION_REVIEW_7C_7D, import-export skill; at closure: DATABASE_RELATIONSHIPS (7B–7F sections), KNOWN_ISSUES (KI-121…124 new; KI-118 / KI-120 updated), DEVELOPMENT_ROADMAP §9 status, KI120_DELETION_MANIFEST (executed) |
| 8 | 7G not required | — |

## Open risks and known issues (recorded 2026-12-16: 1 → KI-121, 3 → KI-122, 4 → KI-123, 2 → KI-118; also KI-124 fixed)
1. **Transport allocation import is not all-or-none across batches** (ADR-060, by design: the fee-setup lock). A stopped run leaves earlier batches saved; a re-run continues. The UI says so.
2. **Integration latency on Test (KI-118)** made 20 non-transport files fail in the 7A regression run; expect to re-run failing files one at a time.
3. **Library catalogue re-import refuses** rows whose accession number already exists (7B design) instead of skipping them as the 7F imports do — a re-run of the same file reports problems, it never duplicates. Acceptable; documented for users.
4. **Import window demotion race** (window review Low): a demotion committing during a running import does not stop that one import (≤ 60 s, window ≤ 30 min). Accepted.

## Path to closure (in order; each step needs the owner)
1. Owner adds `PRIVATE_STORAGE_LOCAL_DIR` to the project `.env` → `npm run env:check` passes → apply the two **approved** 7B migrations to Development (SHA-256 verified), then Test with approval.
2. Owner SQL approval for 7C (`a29b59dc…`), 7D (`d75ad906…`), 7E (`adf9cfa3…`) and 7F (`d662bb5e…`) → apply to Development, then Test.
3. Run the 7B–7F integration suites on Test, one file at a time; fix failures.
4. ~~Simulated-term reconciliation~~ (done 2026-12-16). E2E journeys 7 / 7 on Test (2026-12-16). KI-120 resolved 2026-12-16 (owner-approved deletion of the 207 manifest rows on Test; 0 leftovers). `certificates-m2` **6 / 6** on Test (07:53 UTC re-run, 140.5 s, incl. 20 parallel issues; no settings changed). Test current session restored to 2026-27; five suites no longer overwrite settings after a failed setup (KI-118).
5. ~~`npm run rbac:matrix`, finish the docs (criterion 7), record the new KIs~~ (done 2026-12-16).
6. Owner approval to commit, push the branch (CI) and sign off Phase 7.
