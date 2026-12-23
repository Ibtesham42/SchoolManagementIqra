# Testing Strategy

## Layers

| Layer | Tool | Scope | DB |
|---|---|---|---|
| Unit | Vitest | Pure logic: roll-number ordering, ID formatting, fee/late-fee/concession calc, payroll calc, grade calc, import parsers & validators, sanitizers, permission resolution | none |
| Integration | Vitest | Services through Prisma: transactions, sequences under concurrency, RBAC/policy enforcement, audit writes, webhooks | real Postgres (dedicated test DB, reset per file via transaction rollback or truncate) |
| E2E | Playwright | Critical user journeys in a browser, projects: Desktop Chrome, Pixel 7, iPhone 14 | seeded test DB |
| Accessibility | `@axe-core/playwright` | Every e2e page visited is scanned; no serious/critical violations | — |
| PDF | Vitest | Generated PDFs: text extraction asserts required fields present and sensitive fields absent | — |

Mocks are allowed only for external providers (payment gateway, LLM, email). **Never mock Prisma** in integration tests.

## Mandatory test cases (traceable to spec)

- Auth: login success/failure, lockout, session expiry, revocation on deactivate, password reset single-use.
- RBAC: for each sensitive endpoint, a table-driven test over all 13 roles asserting allow/deny; IDOR tests (teacher accessing non-assigned section, parent accessing another child).
- Admission: required fields, duplicate detection, 50 concurrent creations → unique, gap-free (per transaction success) IDs.
- IDs immutable on edit.
- Roll numbers: alphabetical case-insensitive (`amit`, `Ananya`, `ÁNIL`), per-section, tie-breaks, preview has no side effects, finalize locks, correction audited, student IDs untouched.
- ID cards: PDF contains required fields; QR resolves to verify page without PII.
- Payroll: LOP, half-days, advance recovery, bonus/arrears, maker ≠ checker, slips snapshot unaffected by later structure change.
- Fees: concessions, late fees, installments, partial payments, allocation, duplicate transaction ref rejection, webhook signature invalid → rejected, replayed webhook → no double credit.
- Attendance: one record per student per day, percentage calc with holidays.
- Transport: route capacity, fee linkage.
- Import: mapping, validation errors reported per row, duplicates skipped, re-running the same file is idempotent.
- Export: sensitive columns excluded without permission; CSV formula injection neutralised.
- Chatbot: answers from active published knowledge only; inactive/draft never retrieved; unknown → contact-office fallback; refuses personal-data questions.
- CMS: draft not visible publicly; publish revalidates; sanitized HTML.
- Mobile: e2e journeys (login, mark attendance, collect fee, admission step 1–5) pass on Pixel 7 & iPhone 14 projects.

## Running the suites

| Suite | Command | Needs |
|---|---|---|
| Unit | `npm test` or `npm run test:unit` — **always offline** (KI-043): only `tests/unit`, `.env` is never loaded (`envDir: false`, no dotenv), every database URL is removed from the test process | nothing |
| Integration | **only** `npm run test:integration` — the explicit opt-in (`npm_lifecycle_event`) collects `tests/integration`, sets `SCHOOL_ERP_INTEGRATION_TESTS=1` and loads `.env`; each file also requires `TEST_DATABASE_URL` (Neon `test` branch, migrated via `.env.test` + `DOTENV_PATH` inside `try/finally` — NEON_SETUP_GUIDE §7.2). A configured `.env` alone never starts them | test DB, owner approval (G5) |
| E2E | `npm run build` (again after `test:e2e:test`, which removes the `.env` copy from `.next/standalone`), copy `.next/static` into `.next/standalone/.next/`, start `node .next/standalone/server.js`, then `E2E_BASE_URL=… E2E_DATABASE_URL=<dev DB> npm run test:e2e` | dev DB seeded |
| **E2E on Test (phase closure)** | `npm run test:e2e:test` (owner runs it; extra Playwright args after `--`, e.g. `npm run test:e2e:test -- tests/e2e/phase1.spec.ts`). See "E2E on the Test branch" below | `.env` with `TEST_DATABASE_URL`, `TEST_TARGET_*`, `SEED_TARGET_*`, `FORBIDDEN_*`, `SESSION_SECRET`; Test migrated and seeded; port 3123 free |
| E2E degraded | also start a second instance with an unreachable `DATABASE_URL` and set `E2E_DEGRADED_BASE_URL` | — |
| Architecture | `npm run check:deps` (cycles + layer boundaries) and `npm run lint` (layer rules, unsafe-SQL ban) | — |
| E2E deep health | set `E2E_CRON_SECRET` to the test server's `CRON_SECRET` to exercise `/api/health?deep=1` | — |
| RBAC matrix doc | `npm run rbac:matrix` after changing `src/lib/rbac/catalog.ts` (a unit test fails if the doc is stale) | — |

| E2E offline (no DB) | start the server with an unreachable `DATABASE_URL`; set `E2E_BASE_URL` and `E2E_DEGRADED_BASE_URL` to it and leave `E2E_DATABASE_URL` unset → auth-pages + degraded specs run, DB specs skip as **pending** | — |

### E2E on the Test branch — `npm run test:e2e:test` (scripts/e2e-test.ts)

Full regression (owner approval for each start): `npx tsx tests/e2e/stage3-runner.ts <new folder> [--resume <earlier folder>]` runs every spec one at a time through this launcher and compares a read-only database snapshot after each; any unexplained change stops it. The daily clean-up job and the seeded-admin sign-in are always off here (KI-140).

- **From a git worktree** (no `.env` of its own; 7A-M6): `npx tsx scripts/e2e-test.ts --env-from <absolute path of the folder holding .env> [Playwright args]`. The `.env` there is read only; build, server and Playwright stay in the worktree; every target check applies; refused if the worktree has its own `.env`. Playwright `--grep` patterns must not start with `/` (read as a regex literal — the filter then silently matches nothing).

Fail-closed launcher for the DB-backed e2e suite. Order of work, each step only after the previous one passed:

1. **Shell check** — refuses if `DATABASE_URL`, `DIRECT_URL`, `TEST_DATABASE_URL`, `DOTENV_PATH`, `DOTENV_CONFIG_PATH` or any `E2E_*` target variable is set in the shell (the target comes from `.env` only).
2. **Target check, no connection** (`E2E_TEST_TARGET` in `src/lib/db-target-guard.ts`): `TEST_DATABASE_URL`'s host is `TEST_TARGET_ENDPOINT_ID`; the Test ids are not development (`SEED_TARGET_*`) nor production (`FORBIDDEN_*`); all of them must be set.
3. **Live, read-only** (`BEGIN READ ONLY`): the server reports exactly `TEST_TARGET_BRANCH_ID` / `TEST_TARGET_ENDPOINT_ID`; every folder in `prisma/migrations` is applied; roles SUPER_ADMIN / TEACHER / PARENT exist. **Never migrates, seeds, resets or deletes** — if Test is behind it stops and names what needs owner approval.
4. Port 3123 must be free; `next build` (20 min limit) with `DATABASE_URL` = `DIRECT_URL` = the verified Test URL; static files copied into `.next/standalone`.
5. `node .next/standalone/server.js` on `127.0.0.1:3123` (2 min start limit) with the Test URL, `EMAIL_PROVIDER=log`, `AI_PROVIDER=none`, a fresh temporary private-storage folder (deleted afterwards), `TRUSTED_PROXY_HOPS=1`. Server output goes, redacted, to `playwright/.cache/e2e-server.log` (git-ignored).
6. Playwright with `--project=desktop-chrome --project=pixel-7 --project=iphone-14` (60 min limit; 60 s per test via `E2E_TEST_TIMEOUT_MS`, because every step crosses the network to Neon) and `E2E_TEST_BRANCH_ONLY=1`: global-setup / global-teardown repeat the Test-only check before writing. They create and remove only `e2e-*` users (audited, under the Super Admin lock), `E2E-*` synthetic families and the rate-limit buckets of the e2e client IPs (198.51.100.11–13, TEST-NET-2) and e2e users — never other data.
7. The server is always stopped and the storage folder removed; every line printed passes a redactor (postgres URLs and secret-looking `.env` values → `[redacted]`).

**Expected output (passing run, abridged):**

```
[e2e:test] step 1/5 — verifying the database target (Test only) …
[e2e:test] target verified (read-only): Test branch br-… / endpoint ep-…; not development, not production; N/N migrations applied; roles present.
[e2e:test] step 2/5 — production build (next build) …
   … next build output …
[e2e:test] step 3/5 — starting the server on http://127.0.0.1:3123 (database: Test) …
[e2e:test] server is up.
[e2e:test] step 4/5 — Playwright on desktop-chrome, pixel-7, iphone-14 (limit 60 min) …
Running N tests using 1 worker
  ✓ [desktop-chrome] › tests/e2e/phase1.spec.ts …
  -  [pixel-7] › tests/e2e/degraded.spec.ts … (skipped: needs E2E_DEGRADED_BASE_URL)
  N passed, M skipped
[e2e:test] step 5/5 — stopping the server and removing the temporary storage folder …
[e2e:test] finished in K min.
[e2e:test] RESULT: all e2e tests passed (Test branch).
```

Skipped as expected: `degraded.spec` (needs a second server with an unreachable DB) and `seeded-admin.spec` (needs `E2E_SEED_ADMIN_*` in the shell). **Exit codes:** 0 passed · 1 tests failed · 2 refused (shell / target / Test not migrated or seeded / port busy — nothing started) · 3 build failed · 4 server did not start · 5 time limit · 130 interrupted. If a run is killed mid-way, leftover `e2e-*` records are removed by the next run's setup.

Skipped tests are reported as skipped, never as passed. A run against a local PostgreSQL is useful for development but does not replace the Neon run.

## Local UI audit

`docs/LOCAL_UI_AUDIT.md` records a browser audit (Playwright + axe) at desktop, tablet (iPad) and phone (Pixel 7): every reachable page, interaction checks, and evidence categories — visually verified, functionally verified, database-dependent (not verified), not implemented. Repeat it for every ERP screen once a database is available (the ui-accessibility skill has the checklist). Recommendation: add an iPad project to `playwright.config.ts`.

## CI (GitHub Actions)

`.github/workflows/ci.yml` is the **offline** gate: `npm ci` → `typecheck` → `lint` → `check:deps` → `test:unit` → `npm audit --omit=dev --audit-level=low` → `build`, on Ubuntu, Node 26, 20-minute timeout, read-only token, actions pinned to commit SHAs, outdated runs cancelled. See README → "Continuous integration".

Not in CI (need a database or a running server): `test:integration`, `test:e2e`, `db:*`, `env:check`. They run locally/against Neon branches until a disposable CI database is introduced (ROADMAP).

CI sets one non-secret placeholder, `DIRECT_URL=postgresql://ci:ci@127.0.0.1:5432/ci_placeholder_not_used`, because `npm ci` → `postinstall` → `prisma generate` loads `prisma.config.ts`, which requires the variable to be defined. Nothing connects to it.

## Gates

`npm run lint && npm run typecheck && npm test` must pass before any commit claiming a feature; `npm run test:e2e` before closing a phase. Coverage target: ≥ 90% lines on `src/modules/**/**.service.ts` and pure calc libs.
