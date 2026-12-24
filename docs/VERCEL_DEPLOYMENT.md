# Vercel deployment

Decision: **ADR-062** (owner, 2026-12-23): Vercel is the only application host. Status: **prepared, nothing deployed.** Every step marked **[approval]** needs the owner's separate yes. Never paste a secret into chat, docs or a commit.

## What is different on Vercel

| Topic | Behaviour |
|---|---|
| Build | `npm ci` then `npm run build` (`vercel.json`). `standalone` output is switched off there only; other hosts are unchanged |
| Prisma | The client is generated on install. `DIRECT_URL` must exist, so set the **placeholder** below. Migrations never run from Vercel |
| Files | `PRIVATE_STORAGE_DRIVER=vercel-blob` with a **private** Blob store. Private documents are encrypted by the app before upload and served only through the ERP's own routes |
| Upload size | Documents up to **4 MB** (Vercel refuses requests over 4.5 MB). Elsewhere 10 MB |
| Daily job | `/api/cron/cleanup` accepts GET or POST with the same `CRON_SECRET`. No schedule is configured. Without the secret it refuses every call |
| Git | `git.deploymentEnabled` is `false`: a push never deploys. Do not connect the GitHub repository |
| Start-up check | `src/lib/deploy-target.ts`: the app refuses to run on the wrong database, with local storage, or with test / seed settings present |

## Variables

Enter them in the Vercel dashboard for **Preview** only. Leave Vercel's **Production** variables empty until go-live.

| Variable | Value |
|---|---|
| `DATABASE_URL` | Pooled address (`-pooler`) of the demo database |
| `APP_DATABASE_ENDPOINT_ID` | Its endpoint id (`ep-…`). Not a secret |
| `FORBIDDEN_ENDPOINT_IDS` | Endpoint ids of Production, Development and Test, comma-separated. Not secrets |
| `DIRECT_URL` | `postgresql://placeholder:placeholder@localhost:5432/placeholder` |
| `APP_URL` | The deployment's own `https://` address |
| `SESSION_SECRET`, `DATA_ENCRYPTION_KEY`, `DATA_HMAC_KEY`, `DOCUMENT_VERIFICATION_KEY`, `NEXT_SERVER_ACTIONS_ENCRYPTION_KEY` | New 32-byte base64 keys, all different, never copied from another environment |
| `DATA_ENCRYPTION_KEY_VERSION`, `DOCUMENT_VERIFICATION_KEY_VERSION` | `1` |
| `PRIVATE_STORAGE_DRIVER` | `vercel-blob`. Vercel adds the store's own credentials when the store is connected |
| `RATE_LIMIT_DRIVER`, `DB_POOL_MAX`, `TRUSTED_PROXY_HOPS` | `postgres`, `3`, `1` |
| `EMAIL_PROVIDER`, `AI_PROVIDER` | `none`, `none` |

Do not set `CRON_SECRET` for the demo, or any `TEST_`, `E2E_`, `SEED_`, `DRILL_` or `DEMO_` variable.

## Databases

| Environment | Database |
|---|---|
| Laptop | Development |
| Automated tests | Test |
| Vercel Preview (demo) | A **separate Neon project** with its own keys and file store. Not a branch: a branch copies its parent's data |
| Vercel Production | None yet |

## Demo data

`.env.demo` (git-ignored, written by the owner, in the folder the commands run from) holds:

- `DEMO_DATABASE_URL` (pooled), `DEMO_DIRECT_URL` (direct), `DEMO_TARGET_BRANCH_ID`, `DEMO_TARGET_ENDPOINT_ID`;
- the ids that must be refused: `SEED_TARGET_BRANCH_ID` / `SEED_TARGET_ENDPOINT_ID` (Development), `TEST_TARGET_BRANCH_ID` / `TEST_TARGET_ENDPOINT_ID` (Test), `FORBIDDEN_BRANCH_IDS` / `FORBIDDEN_ENDPOINT_IDS` (Production);
- the same `SESSION_SECRET`, data, HMAC and verification keys as the Vercel Preview, and `APP_URL`;
- `DEMO_PASSWORD_ADMIN`, `_PRINCIPAL`, `_ACCOUNTANT`, `_TEACHER`, `_PARENT`, `_STUDENT`: six different passwords of the owner's choice.

| Command | What it does |
|---|---|
| `npm run demo:check` | Read-only: proves which database it is and whether it is empty |
| `npm run demo:migrate` | **[approval]** Applies the reviewed migrations |
| `npm run demo:load` | **[approval]** Roles and settings, 8 staff, 50 students in 5 sections, timetable, 10 days of attendance, fees, one published exam, notices and the public website |

All of it is made up. The loader uses the ERP's own services, so the audit log and numbering are real. It fills only an **empty** database and never deletes anything. If a load is interrupted, or to start again, the owner resets the demo database in the Neon console and repeats the two commands.

Logins: `demo.admin`, `demo.principal`, `demo.accountant`, `demo.teacher`, `demo.parent`, `demo.student`.

## Deploying the demo

1. Owner: Vercel account and plan, Neon demo project, private Blob store. Create the store and choose the function region next to the Neon region; add `"regions"` to `vercel.json` once it is known.
2. `demo:check`, then **[approval]** `demo:migrate`, then **[approval]** `demo:load`.
3. Owner enters the Preview variables and runs `vercel login`.
4. **[approval]** One Preview deployment by command line from this folder, never `--prod`.
5. Check in a private browser window that Vercel's protection asks for access, then use one share link: public pages open, `/admin/login` opens, ERP pages refuse.
6. Owner: sign in, upload a document, open a PDF.

## Production project (owner decision 2026-12-24)

Vercel project `school-management-iqra`, Production variables only, on the existing Neon Production branch. The GitHub connection was removed and a private Blob store (`school-erp-private`, Singapore) connected on 2026-12-24. Functions run in `sin1`. **Live since 2026-12-24** from the branch folder (uncommitted changes included): 28 / 28 migrations, roles, placeholder settings and the first Super Admin are on Production; public pages and both sign-in pages answer 200. Not yet checked there: a real sign-in, file upload and PDF.

## First-time Production database setup

**Run on 2026-12-24 (owner-approved).** `scripts/production/fill-golive.ps1`, run by the owner, fills the file. Reads only `.env.golive` (git-ignored, filled in by the owner, never uploaded), which holds `PROD_DATABASE_URL` (pooled), `PROD_DIRECT_URL` (direct), `PROD_ADMIN_USERNAME`, `PROD_ADMIN_PASSWORD`, `PROD_TARGET_*` (Production) and the Development / Test ids that must be refused. Delete the file afterwards.

| Command | What it does |
|---|---|
| `npm run prod:check` | Read-only: proves it is Production; shows how many tables, migrations and users it has |
| `npm run prod:migrate -- --confirm-production` | **[approval]** Applies every migration in the folder, including `20261222000000_phase9_assistant` |
| `npm run prod:seed -- --confirm-production` | **[approval]** Roles, permissions, placeholder school settings and the first Super Admin. Never changes an existing user |

## Plan and cost

- **Hobby** is for personal, non-commercial use. Vercel's guidelines count financial gain by anyone involved, including a paid developer, so a client demo probably doesn't qualify.
- **Pro** ($20 a month when checked on 2026-12-23) is needed for a school in production. Extra usage has no cap by default: set a spending limit first. This is an owner-approved exception to the free-only policy (ADR-016) when the owner buys it, not before.

## Not proven until the first Preview

Build memory and the native modules (`sharp`, Argon2) on Vercel's machines, Blob uploads against a real store, and speed with the chosen region.
