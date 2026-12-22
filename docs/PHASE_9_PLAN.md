# Phase 9 plan: AI school assistant

**Status:** DRAFT (2026-12-22). **Owner decision 2026-12-22:** initial scope = public school information only; search first; optional AI with strict cost and usage controls; no private student, parent, staff or financial data (P9-O1 and P9-O2 decided as recommended). The pure answer core (M2, no database) is implemented offline: `src/lib/ai/provider.ts`, `src/chatbot/{answer,faq,privacy,text}.ts`, unit tests `tests/unit/chatbot-answer.test.ts` (15 / 15). No migration exists yet; the schema below is a proposal that goes through the database-migrations workflow (create-only → SQL review → owner approval → development / Test only).

**Basis:** DEVELOPMENT_ROADMAP §11; ADR-010 (pgvector + FTS in the same Postgres), ADR-011 (assistant isolated from ERP code, lint-enforced), ADR-016 (free only), ADR-019 (`lib/usage` caps), ADR-020 (no LLM by default); `.claude/skills/chatbot-knowledge`.

**Already in place:** permissions `chatbot.manage` and `chatbot.analytics` (Super Admin only); rate-limit rule `RULES.chatbot` (20 per 10 min); the ESLint / check:deps layer rule that forbids `src/chatbot/**` from importing modules, app or components; env names `AI_PROVIDER` (default `none`), `AI_MODEL`, `AI_BASE_URL`, `AI_API_KEY`, `AI_DAILY_REQUEST_LIMIT` (default 0), `EMBEDDING_PROVIDER` (default `none`).

---

## 1. Decisions for the owner

| # | Question | Recommendation |
|---|---|---|
| P9-O1 ✔ decided 2026-12-22 | **Audience.** Public visitors only (approved roadmap), or also signed-in parents / staff? | **v1 = public visitors only, public knowledge only.** The assistant never reads ERP data (ADR-011). Personal questions ("my child's fees / marks / attendance") get a fixed answer with a link to the relevant portal page; the portal already enforces RBAC and child isolation. A signed-in assistant that reads ERP data would need a new ADR, its own threat model and a separate phase. |
| P9-O2 ✔ decided 2026-12-22 | Staff-only knowledge (for example, internal policies) in v1? | **No.** It would make the public endpoint carry an authenticated mode. Revisit after go-live. |
| P9-O3 | LLM in v1? | **Off by default** (`AI_PROVIDER=none`, `AI_DAILY_REQUEST_LIMIT=0`). The code path is built and tested with a mock provider; switching it on needs the school's review of the provider's terms for minors and data use, and a cap. |
| P9-O4 | Embeddings in v1? | **No.** Postgres full-text search plus FAQ matching. pgvector columns can be added later without changing the API. |
| P9-O5 | File ingestion (PDF / DOCX)? | **Yes, text-reviewed:** extracted text is shown to the Super Admin and stored only after approval. Needs two parser dependencies (`pdf-parse`, `mammoth`; MIT / BSD-2, no install scripts) — owner approval of the dependencies. Alternative: manual text + FAQ only (no new dependency). |
| P9-O6 | Use published CMS content as knowledge automatically? | **Yes, read-only:** published CMS pages / notices / downloads' titles are indexed as a knowledge source; drafts never. Super Admin can exclude an item. |
| P9-O7 | Chat log retention | **90 days**, then purged by the daily cleanup; IP kept only as an HMAC; no names or phone numbers stored on purpose (input is redacted before storage, see §4). |

## 2. Scope (v1)
- Public widget on the website (works without JavaScript as a plain form page `/assistant`; the widget enhances it).
- Answer pipeline: FAQ → full-text retrieval over approved knowledge → fixed fallback ("please contact the school office", from settings). Optional LLM step only when enabled and under the cap.
- Super Admin screens under `/erp/assistant`: knowledge items (create / edit / review / publish / deactivate, version history), FAQs, assistant settings (enabled, fallback text, greeting, instructions for the optional LLM), test console, analytics (volume, unanswered questions, feedback).
- Audit of every knowledge, FAQ and settings change; analytics for `chatbot.analytics`.

Out of scope for v1: ERP data of any kind, signed-in mode, embeddings, voice, languages other than the CMS's.

## 3. Data model (proposal; migration needs review)
- `assistant_knowledge` — id, title, source (`MANUAL` / `FILE` / `CMS`), source_ref, body (reviewed text), status (`DRAFT` / `PUBLISHED`), is_active, version, created_by / updated_by, timestamps, `tsv` generated column (GIN index). Retrieval filters `status = 'PUBLISHED' AND is_active` **inside the SQL**.
- `assistant_chunk` — id, knowledge_id (cascade), ordinal, text, `tsv` (GIN). Chunks are rebuilt on publish.
- `assistant_faq` — id, question, answer, keywords, is_active, version, timestamps.
- `assistant_conversation` / `assistant_message` — visitor id (random cookie), ip_hmac, redacted question, answer kind (`FAQ` / `RETRIEVAL` / `LLM` / `FALLBACK` / `REFUSED`), chunk ids used, latency, feedback; purged after 90 days.
- Settings: a JSON block in `school_setting` (`assistant`), validated by Zod.
- No foreign key from any assistant table to an ERP table.

## 4. Security and privacy
- **Isolation:** `src/chatbot/**` may import only `lib/*` and its own code; lint + check:deps already enforce it. A unit test reads the Prisma models the chatbot code touches and fails on anything outside the assistant tables and `school_setting` (assistant block) / published CMS read model.
- **Personal data:** questions naming a student, staff member, salary, fee of a named child, Aadhaar / phone patterns are answered with the fixed portal-link refusal; phone / Aadhaar-like numbers and emails are redacted before a message is stored or sent to any provider.
- **Prompt injection (LLM mode):** retrieved text is passed as quoted data; fixed guardrails; the answer must cite retrieved chunks or it is replaced by the fallback.
- **Abuse / cost:** `RULES.chatbot` per visitor and IP; a school-wide daily cap through `lib/usage.consume("ai.request")` (warning at 80 %, hard stop at the cap); input ≤ 500 characters; public endpoint caches FAQ / knowledge reads (no DB hit per request for the FAQ path, per security rules).
- **Files:** uploaded source files go to private storage via `lib/storage`; only reviewed text is published.
- Security review (security-auditor) before closure.

## 5. Milestones
1. **M1 schema + knowledge admin:** migration (reviewed), knowledge / FAQ services with `authorize` + audit, `/erp/assistant` screens (360 px), unit + integration (RBAC: 13 roles, only Super Admin manages).
2. **M2 retrieval + public answer path (no LLM):** FTS ranking, thresholds, fallback, `/assistant` page + widget, rate limit, usage, redaction, chat log + 90-day purge in the daily cleanup. Tests: draft / inactive never retrieved; unknown → fallback with the provider never called; personal-data refusal; isolation test.
3. **M3 CMS source + file ingestion** (if P9-O5 / O6 approved): indexing of published CMS items; PDF / DOCX text extraction with review.
4. **M4 optional LLM provider:** `LLMProvider` interface, `none` and `openai-compatible` adapters, mock in tests; guardrails, citation check, cap. Stays disabled.
5. **M5 analytics + test console.**
6. **M6 quality gate:** e2e (visitor asks, gets FAQ / retrieval / fallback; admin publishes and the answer changes; 360 / 768 / 1280; axe), security review GO, closure review.

## 6. Tests (definition of done)
Unit (pipeline, redaction, ranking, guardrails, isolation), integration on Test (services, RBAC table over 13 roles, retrieval filters, purge with exact-id cleanup), e2e (journeys above), security review GO, no open High issue.
