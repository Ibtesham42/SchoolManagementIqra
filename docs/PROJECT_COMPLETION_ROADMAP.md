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

### 0.1 Current state (checked 2026-12-22)
- **Branches:** `main` = `feda713`; `feat/phase7b-library` = `8581345` (9 commits ahead of `main`, `main` is its ancestor); `feat/phase8-public-cms` = `b4c3b67` (1 commit on top of `8581345`). All three are on origin and identical to local. **No PR exists yet** (no `refs/pull/*` on origin). `gh` is not installed on this machine, so PRs are opened by the owner from the prepared compare link.
- **Phase 8 is committed** (`b4c3b67`, owner-approved 2026-12-20): 8A, 8B, 8C including 8C-M3 enquiries with e2e `enquiries` 3 / 3 on Test, and a Phase 8 security review (conditional GO, 0 Critical / 0 High). So §2 A1, B1 and C1 are done; their rows below are historical.
- **`feat/phase8-public-cms` is now `88240d8`** (exact-id cleanup committed and pushed 2026-12-22). Uncommitted: `docs/PHASE_9_PLAN.md` (draft), the fixture-year count added to `e2e-baseline.test.ts`, and this file's later updates.
- **KI-118** (full integration regression) is still open.

### 0.2 Critical path to completion
1. **M-cleanup:** owner review of the exact-id cleanup, then commit + push to `feat/phase8-public-cms` (approval).
2. **M-PR1:** PR `feat/phase7b-library` → `main`; CI green; owner signs PHASE_7_CLOSURE_REVIEW; merge (approvals).
3. **M-regression (A3, A4; closes KI-118):** every integration file, then every e2e spec, one at a time on Test with exact-id cleanup and before / after snapshots (Test-run approval).
4. **M-PR2:** PR `feat/phase8-public-cms` → `main` after PR 1 is merged; CI green; merge (approvals).
5. **M-8D:** Phase 8D quality gate (scope approval), then B3.
6. **M-9:** Phase 9 assistant: plan → migration review → build → security review (scope + migration approvals). Offline design work can run in parallel with steps 3–5.
7. **M-infra / M-golive:** A5–A8, C2–C4, D2–D6, E1–E7 (host choice, Production approvals, school input).

### 0.3 Milestone log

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
