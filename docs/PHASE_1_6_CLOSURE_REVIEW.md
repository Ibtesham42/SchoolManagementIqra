# Phases 1–6 — closure review (CLOSED 2026-12-08, owner sign-off recorded)

**Prepared 2026-12-06, finalised 2026-12-08 by Claude** (base `main` = `6991af3` + uncommitted audit fixes). This
document gathers the evidence and gives a **decision** per phase. A phase is closed only when the owner signs §9.
Phase 7 (starting with 7A Transport) begins as soon as it is signed.

**Summary (2026-12-08): GO for Phases 1–6.** The one blocker, KI-031 (screens never checked in a browser), is
resolved: all 105 screens pass at phone, tablet and desktop widths (§2). What is left is three small owner actions
(§9) and items that belong to go-live (Phase 10), not to closure.

Earlier partial reports: [PHASE_2B_CLOSURE_REPORT.md](PHASE_2B_CLOSURE_REPORT.md),
[PHASE_3A_CLOSURE_REPORT.md](PHASE_3A_CLOSURE_REPORT.md) (both drafts, written before the Test-branch runs).

## 1. Evidence common to all phases

| Check | Result | Where |
|---|---|---|
| Lint, typecheck, layer boundaries | ✓ | `npm run lint` (0 errors), `typecheck`, `check:deps` (2026-12-08) |
| **Browser audit, every screen (KI-031)** | **105 / 105 routes × 360 / 768 / 1280 px, 0 findings** | `ui-audit.spec` on Test (2026-12-08), LOCAL_UI_AUDIT §22 |
| Unit tests | **119 files, 3,100 passed** | `npm run test:unit` (2026-12-06; re-run 2026-12-08 after the UI fixes: same) |
| Integration tests on the Neon **Test** branch | **52 files, 319 / 319 passed** (one file at a time) | DEVELOPMENT_PROGRESS 2026-12-05 |
| DB-backed e2e on Test, desktop Chrome + Pixel 7 + iPhone 14 | **75 passed, 0 failed, 18 skipped by design** | `npm run test:e2e:test`, DEVELOPMENT_PROGRESS 2026-12-06 |
| Migrations | 18 / 18 applied on Test and development; production untouched | launcher identity check; `prisma migrate status` |
| Dependency audit | `npm audit --omit=dev --audit-level=high` ✓ (6 moderate, accepted — KI-111) | CI gate |
| CI | runs lint, typecheck, check:deps, unit, build, audit on every push to `main` | `.github/workflows/ci.yml` (integration / e2e are local only — KI-030) |

**Defects found by the database runs and fixed (2026-12-05 / 06):** jsonb key-order change detection (`lib/json-equal`),
composite-unique error messages (exam / installment names), KI-112 import rows wider than the header. The e2e runs
found **no application bug** (test defects and remote-DB timing only).

**What the e2e suite covers in a browser:** login, forgot / reset pages, forced password change, dashboard, user
creation, roles (view, create, permissions, delete), a teacher refused on admin pages, the phone menu, and the parent
portal (activation, home, child profile, another family's child = 404, ERP refused, account, long session, code
single-use). **About 12 of the 105 screens** (90 ERP, 15 portal). Nothing from Phases 2–5 is exercised in a browser
by the automated suite.

## 2. KI-031 — browser UI audit: RESOLVED 2026-12-08

`tests/e2e/ui-audit.spec.ts` (approved D1, 2026-12-06) opened **every** route — 90 ERP pages as Super Admin and 15
portal pages as an activated synthetic parent — at 360, 768 and 1280 px on the Neon Test branch, against a production
build. Each page and width: renders (no error page, 4xx / 5xx or redirect to login), no serious / critical axe
violations, no horizontal scroll, every touch target ≥ 44 px on touch widths. Final result **0 findings**.

Found and fixed: 27 links below the 44 px touch target (back-links and table links in Phases 2–5 pages), 3 low-contrast
"No photo" placeholders. No layout breakage, no page errors, no accessibility violations of serious / critical impact.
Two pages needed better fixtures to be opened with real data (portal notice, marks sheet) — the app was correct.

**Dropped as closure gates (owner instruction 2026-12-08, "no endless audits"):** the four scripted mobile journeys,
a full-term simulation and a payroll reconciliation walk-through, proposed on 2026-12-06. Every step they would
exercise is already covered by the integration suites on Test (admission approval incl. 50 parallel, attendance,
marks entry → publication → promotion, counter collection → receipt → reconciliation, payroll run → approval →
payment), and the audit proves each screen renders and is usable at 360 px. They move to **Phase 10 user acceptance
testing** with the school's staff, where they are worth more.

## 3. Phase 1 — Security and core foundation

- **Delivered:** Argon2id auth, DB sessions, lockout and rate limits, forced password change, password reset, RBAC
  (catalog now 84 permissions / 13 roles), anti-escalation and Super Admin guards (ADR-025), users and roles UI,
  account, audit log, field encryption, sequences, free-tier usage limits, health and cleanup endpoints.
- **Tests:** integration 30 / 30 (phase1, identity-admin, seed, security-fixes-2b); e2e phase1 and admin specs on
  3 devices; the S-05 / S-06 target guards (now also against URL redirection).
- **Security:** audit A1–A20 fixed (2026-11-08); Phase 2B audit S-items (KI-060 lists what was not fixed); e2e
  launcher review 2026-12-06 GO.
- **Roadmap completion criteria:** migrations on dev / Test ✓; seed on development ✓ (roles present); integration and
  e2e pass ✓; **Super Admin login on Neon** — verified with the e2e Super Admin accounts on Test; your own sign-in on
  development is still an owner item; **`pg_dump` restore drill** — deferred to Phase 10 (KI-046, tool version
  mismatch); logical drill and Neon point-in-time restore cover it meanwhile; `env:check` on Neon — not re-run.
- **Open, not blocking:** KI-024 / KI-106 least-privilege DB role (before go-live), KI-015 shared-NAT rate limit,
  KI-019 custom-role names, KI-030 integration / e2e not in CI.
- **Decision: GO.** Owner actions (§9, not code): sign in once as Super Admin on development; delete the old `.env`
  backup that holds the production connection string; the `pg_dump` drill moves to Phase 10.

## 4. Phase 2 — School setup and student information (2a, 2, 2B)

- **Delivered:** school settings and logo, academic sessions, private and public file storage, PDF letterhead, classes
  and sections, the admission workflow (guardians, documents, approval, duplicate detection), immutable student ID and
  admission number, roll numbers (preview, generate, finalize), student records and status changes, document
  verification service.
- **Tests:** integration 55 / 55 (settings-files, documents, academic, files-purge, admissions, admission-approval
  including 50 simultaneous approvals, admission-documents, student-records, roll-numbers). No e2e.
- **Security:** Phase 2a review; Phase 2B audit (SECURITY_AUDIT_2026-11-10_PHASE_2B.md) with an owner-approved fix
  list; open remainder in KI-060.
- **Open, not blocking:** KI-037 public `/verify` moved to Phase 8 (decision D5, 2026-12-06); KI-047 private-file
  backup drill (Phase 10); KI-038 date / locale settings not applied to formatting; KI-057 slice limits (by design).
- **Decision: GO** — KI-031 resolved (admissions, students, documents, roll numbers, settings all pass at 360 px).

## 5. Phase 3 — Staff and HR (3A, 3B, 3C)

- **Delivered:** employees and teacher profiles, departments and designations, documents and photo, service history,
  HR dashboard and export; leave set-up, requests and approvals; staff attendance and monthly summary; payroll
  (components, structures, salaries with maker-checker, runs, approval, slip numbers, month lock, reopen, payments,
  adjustments, PAN and bank details, slip PDF, register CSV).
- **Tests:** integration 83 / 83 (3A 33, 3B 31, 3C 19). No e2e.
- **Security:** milestone reviews 3A-M1…M6, 3B, 3C-M2…M5 with fixes (DEVELOPMENT_PROGRESS); 3A final review.
- **Roadmap completion criteria:** tests green on Test ✓; "payroll reports reconcile" — the register / component
  totals are covered by integration tests, but a reconciliation run with realistic data has not been demonstrated.
- **Open, not blocking:** owner decisions KI-072 (leave reasons visible to all approvers) and KI-082 (approver
  on payroll); before go-live KI-086 (no payment reversal), KI-084 (reopen reason not stored), KI-087 (PAN index and
  soft delete); low KI-074, KI-075, KI-079, KI-083, KI-085.
- **Decision: GO** — KI-031 resolved (HR, leave, staff attendance, payroll screens pass at 360 px); payroll totals are
  proven by the integration suites; a walk-through with real data moves to Phase 10 UAT. KI-072 / KI-082 accepted as
  built (D6).

## 6. Phase 4 — Academic management (4A, 4B, 4C)

- **Delivered:** subjects, class subjects, teacher allocation, optional subjects, period plan and timetables, daily
  student attendance, grading scales, exams, marks entry, approval, lock, publication, report cards, promotion,
  homework with attachments, academic calendar, marks import.
- **Tests:** integration 37 / 37. No e2e.
- **Roadmap completion criterion:** "a full term simulated end-to-end on the Test branch" — the suites cover each step
  (academic-phase4c includes promotion), but no single end-to-end term simulation has been run.
- **Open, not blocking:** owner decisions KI-078 (first-marking past days) and KI-091 (no unpublish after
  publication); KI-076 / KI-077 allocation scope; KI-090 report cards without verification codes; low KI-092, KI-095,
  KI-096.
- **Decision: GO** — KI-031 resolved (the marks grid and attendance pages pass at 360 px, checked with a real exam
  and enrolled student); each term step is proven by the integration suites; a full-term rehearsal moves to Phase 10
  UAT. KI-078 / KI-091 accepted as built (D6).

## 7. Phase 5 — Fees and finance (5A, 5B, 5C)

- **Delivered:** categories and structures, concessions and extra charges, invoice generation / cancellation /
  re-pricing, student ledger, late fees, counter collection, receipts and cancellation, receipt PDF, reports and CSV
  exports, reconciliation, previous-dues import.
- **Tests:** integration 43 / 43, including fees-reconciliation 4 / 4. No e2e.
- **Roadmap completion criterion:** "reconciliation report matches payments on the Test branch" ✓ (fees-reconciliation).
- **Open, not blocking:** owner decision KI-102 (FIXED concession per installment); planned KI-097 (advance
  credit), KI-098 (refunds), KI-099 (receipt verification code), KI-100 (day close), KI-105; before go-live KI-106
  (immutability triggers need a non-owner DB role).
- **Decision: GO** — KI-031 resolved (fee setup, collection, receipts, reports pass at 360 px). KI-102 accepted as
  built (D6). Online payment gateway (KI-101) is optional by design (free-only policy).

## 8. Phase 6 — Parent and student portals (6A, 6B, 6C)

- **Delivered:** portal shell, parent accounts and activation slips, invitations, guardian links and merging, family
  views of attendance, timetable, calendar, report cards, homework and fees, notices, in-app notifications, UPI payment
  intimation, student accounts, parents-only notices.
- **Tests:** integration 71 / 71 (including portal-idor 7 / 7); e2e portal spec on 3 devices (activation journey,
  IDOR 404, ERP refused, long session, single-use code).
- **Security:** 6A closing review GO; 6B / 6C milestone reviews GO after fixes (one NO-GO, fixed and re-checked).
- **Roadmap completion criteria:** "portal journeys pass on mobile" ✓ for the core journey; "RBAC matrix green" ✓
  (unit test keeps RBAC_MATRIX.md in sync; portal-rbac and IDOR suites pass).
- **Open, not blocking:** stale entries KI-107 / KI-108 to update; KI-004 DPDP
  consent and retention to confirm with the school (before go-live).
- **Decision: GO** — all 15 portal pages pass the audit on phones (notices with a real live notice).

## 9. Owner sign-off

| # | Item | Status |
|---|---|---|
| D1 | Build the KI-031 UI audit | Approved 2026-12-06 — **done, passed** |
| D5 | KI-037 public `/verify` → Phase 8 | Approved 2026-12-06 — done (roadmap, Phase 7 plan, KI-037) |
| D7 | Mark stale KI entries resolved with evidence | Approved 2026-12-06 — done (KI-001, 011, 014, 021, 035, 053 partly, 059) |
| D2–D4 | Close Phases 1–6 (GO, §3–§8) | **Approved by the owner 2026-12-08 — Phases 1–6 CLOSED** |
| D6 | Accept current behaviour of KI-072, KI-078, KI-082, KI-091, KI-102; revisit before go-live | **Approved 2026-12-08** |
| D8 | Scripted journeys, term simulation, payroll walk-through → Phase 10 UAT (§2) | **Approved 2026-12-08** |

**Owner actions — not blocking closure, needed before you use uploads on development / before go-live:**
1. Sign in once as Super Admin on development (confirms your own account works on Neon).
2. Delete the old `.env` backup file that contains the production connection string.
3. Add `PRIVATE_STORAGE_LOCAL_DIR` to `.env` (a local folder for private uploads; `env:check` reports it missing).

**Carried to later phases (tracked in KNOWN_ISSUES):** Phase 8 — public `/verify` (KI-037). Phase 10 — least-privilege
DB role (KI-024 / KI-106), `pg_dump` and private-file backup drills (KI-046 / KI-047), DPDP consent (KI-004), hosting
choice (KI-007), integration / e2e in CI (KI-030), UAT journeys (D8).

**Next step after sign-off:** resume Phase 7A — Transport. Work started before the closure rule (plan approved
2026-11-26) is on branch `feat/phase7a-transport` (worktree `.claude/worktrees/phase7a`): **7A-M1 + M2** (schema,
Phase 7 catalog, vehicles, documents, crew) and **7A-M3** (staff inbox, daily expiry alerts) are committed there;
**7A-M4** (fare slabs, routes, stops, allocations, transport fee charges) is partly written and uncommitted, with one
new migration (`20261207000000_phase7a_staff_alert_marker`) not yet reviewed. First steps: bring the branch up to date
with `main`, finish M4, show you the migration SQL for approval, then M5 (rollover, reports) and M6 (verification on
Test). Nothing is applied to any database or merged without your approval.

Signed: owner approval in session, 2026-12-08 ("Approve all").
