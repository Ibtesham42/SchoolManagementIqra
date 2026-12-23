# Phase 8 — Public School Website and CMS: implementation plan

**Status: DRAFT, started 2026-12-16 on `feat/phase8-public-cms` (based on `feat/phase7b-library` @ `8581345`; Phase 7 is not merged).**
- 8A-M1 (`/verify`) is built and verified on Test.
- Decisions P8-O1, O2, O3, O6, O7, O8 and O10 were **approved as recommended by the owner on 2026-12-16**; P8-O4, O5 and O9 (enquiries, 8C-M3) on **2026-12-17**. All ten are decided. The retention purge (P8-O4) may run against Test or Production only with a separate owner approval; its exact deletion criteria, ownership checks and safety mechanism go to the owner before it is implemented.
- The CMS migration (§5) is **applied to development and Test** (2026-12-16, owner approval). Not Production.

**Scope.** This is the approved scope from DEVELOPMENT_ROADMAP §10. Nothing is added to it.
- Homepage sections and their ordering; about; academics; admissions information and the enquiry form; notices; gallery; events; contact and map; downloads; menu management; the publish workflow.
- Public document verification at `/verify` (owner decision D5, ADR-052, closes KI-037).
- Security and cost requirements:
  - sanitized rich text;
  - CSP `frame-src` for maps only;
  - a rate-limited enquiry form;
  - data caching for public pages (pages stay dynamic, ADR-024).
- Required tests: a draft is never public; the sanitizer; Lighthouse mobile ≥ 90.

**Not in Phase 8:**
- the AI assistant (Phase 9);
- online admission applications or payments;
- news comments;
- multi-language content;
- QR codes (O25: not now);
- Cloudinary as the default store (only an optional driver, P8-O2).

---

## 1. Starting point (checked in the code, 2026-12-16)

**Reused as is:**
- **Permissions:** `cms.read`, `cms.edit`, `cms.publish`, `enquiry.read` and `enquiry.manage` are already in the catalog (`src/lib/rbac/catalog.ts`). No new permissions are needed.
- **Who holds them:**
  - School Admin: all five.
  - Principal: `cms.read`, `cms.publish` and `enquiry.read`.
  - Vice Principal: `cms.read` and `enquiry.read`.
  - Admission Officer: `enquiry.read` and `enquiry.manage`.
- **Files and images:**
  - `lib/storage` and `modules/files` (PUBLIC / PRIVATE visibility, magic-byte checks, random keys);
  - `/api/v1/files/[id]` serves PUBLIC files with the in-process limiter (S-04);
  - `sharp` re-encodes images (`lib/images/photo.ts`).
- **Rate limiting:** `lib/rate-limit` — `hitLocal` (in-process) and the DB buckets. `RULES.publicForm` (5 per hour) already exists for the enquiry form.
- **School profile:** `settings.public` `getSchoolProfilePublic` (5-minute in-process cache) gives the name, address, phones, email, logo and time zone. The public site reads these and never hard-codes them.
- **Staff inbox:** `notifications.staff` `deliverStaff` (ADR-055) and `afterCommit` for notifications sent after the transaction commits.
- **Verification:** the document registry and its HMAC-hashed codes (`lib/verification-code`, `documents.service`).

**Missing:**
- CMS models;
- the `(public)` site;
- an enquiry model;
- a safe rich-text renderer;
- a public data cache;
- the CSP `frame-src` for maps.

`Notice` (P22) is the **internal** school-to-families notice. Public notices are a separate CMS model (§2.3) and never share rows with it.

---

## 2. Design

### 2.1 Module ownership
- `src/modules/verification/` — the public `/verify` flow (built, 8A-M1).
- `src/modules/cms/`:
  - `cms.service.ts` — drafts, publishing, ordering and menus; `authorize` plus audit;
  - `cms.public.ts` — the only public reads: published only, publish window open, not deleted, cached;
  - `cms.schemas.ts`;
  - `sections/<type>.ts` — one Zod schema per homepage or page section type;
  - `rich-text.ts` — a pure parser.
- `src/modules/enquiries/` — the public enquiry intake, plus the ERP inbox under `enquiry.read` / `enquiry.manage`.
- `src/components/public/` — the layout, the section renderers and the rich-text renderer. They take props only and never import `modules` (lint rule).
- `src/app/(public)/` — the public routes.
- `src/app/erp/website/` — the CMS screens.
- `src/app/erp/enquiries/` — the enquiry inbox.

### 2.2 Public verification `/verify` (ADR-052) — BUILT (8A-M1)
- **Fragment hand-off.** A code in the URL fragment is read once, removed from history and POSTed by a server action. It never appears in a query string.
- **Order of work.** Each step can stop the request before the next one:
  1. in-process limits: per IP hash (20 per 10 minutes) and per server instance (300 per minute) — no database;
  2. format check — a malformed code is answered with no database work;
  3. in-process cache: 5 minutes, at most 1,000 entries, keyed by a SHA-256 of the normalized code, "not found" answers included;
  4. the DB bucket per IP (30 per hour, cache misses only);
  5. one indexed lookup over every configured key version.
- **What the answer contains:**
  - the document kind;
  - for certificates: the type, the serial and whether it is a duplicate copy — only for an `ISSUED` certificate;
  - the issue date, as a calendar date in the school's time zone;
  - the school name;
  - the status: valid, revoked or not found.
- **What it never contains:** a name, class, date of birth, any ID, the document id or any snapshot field.
- **Not valid:** a `CERTIFICATE` document whose certificate is not `ISSUED` answers "not found".
- **Revocations** can take up to 5 minutes to show (the cache lifetime, accepted in ADR-052).
- **Certificate PDFs** now print the page address as text ("Check it at <host>/verify"), taken from `APP_URL`. Without a valid `APP_URL` they keep the office-only wording (`lib/public-url.ts`).

### 2.3 Content model (migration draft in §5)
- **`CmsPage`** (slug, title, description, status) with ordered **`CmsSection`** rows (type, sort order, visible flag, `content` JSON validated by the Zod schema of its section type).
  - **Publishing copies the page and its visible sections into `CmsPage.published`**, a JSON snapshot with `publishedAt`, `publishedById` and a version.
  - The public site reads **only the snapshot**. Drafts can't leak through a missed filter, and one row is one cache entry.
  - System pages are created idempotently and can't be deleted: `home`, `about`, `academics`, `admissions` and `contact`.
- **`CmsPost`** — the public notices, news and events (`kind`):
  - title, slug, summary and body;
  - status DRAFT / PUBLISHED / ARCHIVED, with `publishAt` and `expiresAt`;
  - events also have start and end times and a location;
  - an optional cover image (PUBLIC file);
  - a pinned flag; soft delete.
- **`CmsDownload`** — a PUBLIC PDF, with status and publish window.
- **`CmsGalleryAlbum`** and **`CmsGalleryImage`** — PUBLIC images re-encoded to WebP with a required alt text; albums carry the status.
- **`CmsMenuItem`** — header or footer, at most two levels. The link is an internal path or an `https:` / `mailto:` / `tel:` URL. Changes need `cms.publish` (P8-O7).
- **`AdmissionEnquiry`** — personal data:
  - guardian name, phone, optional email, child's name, class sought and message;
  - status NEW / CONTACTED / CLOSED, internal note, handled by;
  - `ipHash` (never the address);
  - retention purge (P8-O4).
- **Settings:** the map embed URL and the social links go in a `website` block inside the existing `school_setting.features` JSON. No column is added.

### 2.4 Rich text (P8-O1)
- The recommended format is a **restricted text markup, rendered to React elements**:
  - paragraphs, `##`/`###` headings, `**bold**`, `*italic*`;
  - `-` and `1.` lists;
  - `[text](url)` links, allowed only for `https:`, `mailto:`, `tel:` or internal `/` paths.
- No HTML is ever stored or rendered, so there is no `dangerouslySetInnerHTML` and no sanitizer dependency.
- The "sanitizer" tests become parser tests: `<script>`, `onerror=` and `javascript:` come out as literal text or are refused.
- **Images in text are not supported.** Images live in sections, posts and the gallery.

### 2.5 Caching and cost (ADR-024)
- Pages stay dynamic (nonce CSP); only **data** is cached.
- `cms.public.ts` reads through an **in-process TTL cache** (`lib/ttl-cache`): pages 60 s, at most 200 entries, missing pages cached too, malformed slugs answered without database work. This is the same pattern as `getSchoolProfilePublic`.
  - *Changed from the first draft (`unstable_cache` + `revalidateTag`, 2026-12-16):* the in-process cache doesn't depend on Next's incremental cache in the standalone server, and the public reads stay unit-testable.
- Publish and unpublish invalidate the entry on the instance that served them, after commit. Other instances catch up within the TTL (60 s), which bounds staleness.
- Snapshot sections are **re-validated on read**. A section that no longer matches its schema is dropped, never rendered.
- A missing page or empty list renders an empty state from the school profile, never invented content.

### 2.5a Website files: publication gate (8B-M2)
- `cms.image` (WebP, re-encoded: at most 1600 px, metadata dropped) and `cms.download` (PDF) are PUBLIC upload purposes, so the CDN-friendly file route serves them.
- **They are served to anonymous visitors only while the content using them is published** (`cms.public.isPublishedCmsFile`: a visible post cover, a visible download, a photo of a published album, or an image in a published page snapshot). A draft's file returns the same 404 as a missing file, even if its id leaks.
- Staff with `cms.read` may preview drafts (`Cache-Control: private, no-store`). Public responses for CMS files are cached for 5 minutes (not 1 day), because content can be unpublished.
- The gate answer is cached for 60 s per id. CMS writes clear it, along with the anonymous-miss memo, so a newly published file appears at once on that instance.

### 2.5b Approvers (8B-M2)
- Publishing and archiving need **`cms.publish` only**, so the Principal (who has `cms.publish` but not `cms.edit`) approves. Pages already worked this way.
- **Editing or deleting anything already published or archived needs `cms.edit` and `cms.publish`** (`requiredToEdit`), so an edit can't change live content without an approver's permission.
- Menus change the live site at once, so every menu write needs `cms.publish` (P8-O7).

### 2.6 Enquiry form
- Zod `.strict()` validation.
- Abuse protection:
  - a honeypot field;
  - a minimum fill time (a signed timestamp);
  - `hitLocal` per IP first, then `RULES.publicForm` (DB, 5 per hour per IP);
  - an in-process per-instance ceiling.
- The enquiry is stored, then staff holding `enquiry.manage` get a staff-inbox notification **after commit** (P8-O5). No email by default.
- The answer is always the same "Thank you" message: no duplicate detection or enumeration.

### 2.6a Enquiry retention purge (P8-O4) — APPROVED 2026-12-17; implemented offline (`enquiries.retention.ts`), NOT scheduled or activated
- **Deletes only:** `admission_enquiry` rows with `status = 'CLOSED' AND closed_at IS NOT NULL AND closed_at < now() - interval '12 months'` (database clock). NEW and CONTACTED rows are never deleted. A reopened enquiry has `closed_at` NULL (CHECK `admission_enquiry_closed`), so it isn't deleted either.
- **Also deletes:** the inbox alerts of exactly those enquiries (`notification.dedupe_key = 'enquiry:<id>'`). Nothing else. audit_log is never touched (append-only; enquiry audit rows hold ids and statuses only).
- **Safety:** one step of the daily cleanup cron. Each run handles at most 500 rows in one transaction:
  1. select the ids `FOR UPDATE SKIP LOCKED`;
  2. delete with the full predicate repeated (`id = ANY($ids) AND status = 'CLOSED' AND closed_at < cutoff`);
  3. the deleted count must equal the selected count, otherwise roll back.
  - The cutoff must be at least 365 days before the database's `now()`, or the step refuses (guards against clock or interval mistakes).
  - One audit summary row `enquiry.purge` records the count and cutoff (no personal data).
  - A read-only dry run prints counts only.
- **Execution:** never against Test or Production without a separate owner approval naming the environment. Integration tests use synthetic rows with a back-dated `closed_at` and exact-id cleanup.

### 2.7 CSP and maps (P8-O3)
- `frame-src` changes from `'none'` to `https://www.google.com` only.
- The embed URL is validated to `https://www.google.com/maps/embed?…` when saved.
- The map renders only on the contact page, with a text address and a link as the fallback.

---

## 3. Owner decisions needed

| # | Decision | Recommendation (owner-approved 2026-12-16 where marked ✔) |
|---|---|---|
| P8-O1 | Rich-text format | ✔ **(rec., approved)** Restricted text markup rendered to React; no HTML, no new dependency. Alternative: HTML with `sanitize-html` (new dependency, needs review) |
| P8-O2 | Public media store | ✔ **(rec., approved)** The existing storage driver (local / S3-compatible) with PUBLIC visibility; Cloudinary only as an optional later driver (ADR-016) |
| P8-O3 | Map embed | ✔ **(rec., approved)** Google Maps embed URL in settings; CSP `frame-src https://www.google.com` only |
| P8-O4 | Enquiry retention | ✔ **(rec., approved 2026-12-17)** Purge 12 months after closing (cleanup cron); NEW and CONTACTED are kept. Never run against Test / Production without a separate owner approval |
| P8-O5 | Enquiry alert | ✔ **(rec., approved 2026-12-17)** ERP staff inbox for `enquiry.manage` holders only, after commit. **No email notifications** |
| P8-O6 | Publish model | ✔ **(rec., approved)** Page-level snapshot (§2.3); posts, downloads and albums publish per row with a window |
| P8-O7 | Menu changes | ✔ **(rec., approved)** `cms.publish` only, immediate, audited |
| P8-O8 | Empty site | ✔ **(rec., approved)** With nothing published, `/` shows the school profile (name, address, phones) and the sign-in link — today's behaviour |
| P8-O8a | Empty site (2026-12-23, owner request) | Replaces P8-O8: with nothing published, `/` shows the school name, links to the public pages, published notices / events and contact details. Family sign-in in the header, staff sign-in (`/admin/login`) in the footer |
| P8-O9 | Bot protection | ✔ **(rec., approved 2026-12-17)** Hidden honeypot field, minimum fill time and server-side rate limits; **no CAPTCHA** (free-only policy, ADR-016) |
| P8-O10 | Public notices vs internal notices | ✔ **(rec., approved)** Separate models (§1); the ERP never copies portal notices to the public site |

---

## 4. RBAC
- No new permissions.
- `cms.edit` edits drafts. `cms.publish` publishes, archives, reorders published content and manages menus.
- `enquiry.read` lists and views enquiries; `enquiry.manage` changes status and notes.
- Each new endpoint gets a table-driven RBAC integration test over all seeded roles. Forbidden roles get 403 / `ForbiddenError`.
- `/verify` and the public pages are unauthenticated by design. They read only published or minimal data.

---

## 5. Schema changes (expand-only; DRAFT, not applied)
- Migration `20261216000000_phase8_cms` (§2.3 models) is drafted offline from `prisma/schema.prisma`. The review packet (full SQL, SHA-256, indexes, constraints, rollback, data impact) is in `docs/PHASE_8_MIGRATION_REVIEW.md`.
- It needs **owner approval naming the file and the environment** (development, then Test) before `prisma migrate deploy`.
- No existing table changes, apart from foreign keys pointing **to** `user` and `stored_file`.

---

## 6. Milestones

| Milestone | Content | Needs DB approval | Status |
|---|---|---|---|
| **8A-M1** | `/verify` (§2.2), certificate PDF verify address | No | **Built**: unit 53, integration 4/4 + documents 6/6, e2e 12/12 on Test (2026-12-16) |
| 8A-M2 | CMS schema and migration draft, review packet | Apply: yes | **Applied** to development and Test on 2026-12-16 (owner approval; `env:check` passed; drift 0). SHA-256 `3a177929…1683`; verified offline first on PGlite (27 migrations, 24 probes, rollback) |
| 8B-M1 | `rich-text.ts` parser and renderer, section schemas, CMS services (pages, sections, publish snapshot), cached `cms.public.ts` | Integration: yes | **Code written offline**: `lib/rich-text`, `components/public/rich-text`, `modules/cms` (rules, sections, schemas, service, public). Unit 31 + 6 pass. Integration `cms-pages` **5 / 5 on Test** (draft never public, snapshot, hidden sections, reorder, image check, RBAC over every role) |
| 8B-M2 | Posts (notices / news / events), downloads, gallery (WebP), menus | Integration: yes | **Services, public reads, upload routes and file publication gate written** (2026-12-16). Unit `cms-content` 15 pass. Integration `cms-content` 7 / 7 on Test (2026-12-16, owner-approved run; exact-id cleanup, KI-125 rows untouched) |
| 8B-M3 | ERP website screens (mobile-first; reorder with up/down buttons) | e2e: yes | **Screens built** (2026-12-16): `/erp/website` hub, pages + section editor (8 types; banner image chosen from gallery photos), notices / news / events, downloads, gallery, menus; uploads work without JavaScript (303 back). Unit `cms-erp-screens` 9 pass. e2e `website.spec.ts` written, **not run** (needs owner approval on Test; see the e2e teardown note in DEVELOPMENT_PROGRESS) |
| 8C-M1 | Public layout, home, about, academics, admissions, contact (map, P8-O3) | e2e: yes | **Done**: e2e `public-site.spec.ts` **7 / 7 on Test** (2026-12-17, run `5b61528d`, owner-approved; exact-id cleanup verified). Built (2026-12-16): `(public)` layout (header/footer menus, profile, social, `/verify` link), home (P8-O8 empty state), 4 system pages from published snapshots, 8 section renderers, contact map (CSP `frame-src https://www.google.com`, ADR-061), ERP `/erp/website/settings` (map + social links, `cms.publish`, audited). Unit `public-site` 14 pass. e2e `public-site.spec.ts` written, **not run** (needs owner approval on Test) |
| 8C-M2 | Notices, news, events, gallery, downloads listings and detail pages | e2e: yes | **Done**: e2e `public-listings.spec.ts` **6 / 6** (run `4a0f7cf8`) and `website.spec.ts` with the public notice checks **9 / 9** (run `6ed5a6c1`) on Test, 2026-12-17, owner-approved; exact-id cleanup verified. Built (2026-12-17): `/notices`, `/news`, `/events` (+ upcoming on page 1), `/gallery`, `/downloads` and the detail pages `/<area>/[slug]`, `/gallery/[slug]`; published rows only through `cms.public`; detail misses capped per instance (`cmsDetailInstanceLocal`, 300 / min, in-process). Unit `public-listings` 14 pass. e2e `public-listings.spec.ts` (read-only) written and the notice journey in `website.spec.ts` extended with anonymous checks — **not run** (needs owner approval on Test) |
| 8C-M3 | Enquiry form and ERP enquiry inbox, retention purge | Integration: yes | **Form + inbox built offline** (2026-12-17; no migration, the table came with `20261216000000`): public form under `/admissions` (honeypot, signed stamp 4 s–6 h, hitLocal per IP 10 / h and per instance 60 / min, then `publicForm` 5 / h per IP), stored with an audit row without personal data; inbox alert `enquiry:<id>` to `enquiry.manage` holders after commit (no email); ERP `/erp/enquiries` (filter by status / assigned to me, 25 per page) and detail (contact links, status, assign to an `enquiry.manage` holder via `handled_by`, internal note; row lock + version + audit). Unit `enquiries` 21 pass. Integration `enquiries` **6 / 6 on Test** (2026-12-17, run `enqmxrjspuf`, owner-approved; exact-id cleanup verified). **Retention purge implemented** (2026-12-17, owner-approved spec §2.6a): `enquiries.retention.ts`, unit `enquiry-retention` 10 on PGlite with every migration; **not scheduled, not activated, never run against a real database**. **E2E spec written** (`tests/e2e/enquiries.spec.ts`, 2026-12-17; offline: lint, typecheck, `--list` 9 entries — runs once on desktop-chrome; run on Test 2026-12-20, run `9beb75a3`, **3 / 3 passed**, owner-approved; includes the KI-127 "please wait" step). **Phase 8 security review** (2026-12-17, offline): conditional GO, 0 Critical / 0 High; M-1, L-1, L-3 fixed (separate detail caches + count-bounded list pages; school-wide daily enquiry ceiling 200 / day; linear rich-text parse); L-2 → KI-127, resolved 2026-12-20 (owner option C). Open: follow-up date / history need a migration (owner decision) |
| 8D | Lighthouse mobile ≥ 90, axe, 360 px, security review, closure review | — | — |

---

## 7. Tests (required)
- **Unit:**
  - rich-text parser (script, `onerror`, `javascript:`, data URLs, nested lists, long input);
  - section schemas;
  - menu URL validation;
  - map URL validation;
  - publish-window predicate;
  - enquiry honeypot and timing;
  - verify flow (done).
- **Integration (Test):**
  - a draft is never returned by `cms.public`;
  - publish window and expiry;
  - the snapshot is unchanged by later draft edits;
  - reorder persists in one transaction;
  - revalidation is called on publish;
  - RBAC matrix for every CMS and enquiry endpoint;
  - enquiry rate limit and storage;
  - the alert is sent after commit;
  - retention purge.
- **e2e (3 devices):** edit, then publish, then visible publicly; draft not visible; enquiry submit; `/verify` (done); axe; 360 px.
- **Lighthouse mobile ≥ 90** on `/`, a listing page and `/verify`.

---

## 8. Risks
- Public pages served from a cold Neon compute would be slow, so the data cache is mandatory and the empty state is cheap.
- `sharp` and libvips in standalone are traced only for `/api/v1/**` (KI-056). CMS image uploads must use an `/api/v1` route, or the tracing includes must be extended.
- The per-instance limiters (verify, files) are per process by design. They are a cost control, not a global guarantee; the DB bucket gives the shared limit.
