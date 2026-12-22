# Phase 8D plan: public website quality gate

**Status:** DRAFT for owner scope approval (2026-12-22). Preparation only; nothing run. Source: PHASE_8_PLAN §8D ("Lighthouse mobile ≥ 90, axe, 360 px, security review, closure review"), PROJECT_COMPLETION_ROADMAP B2.

## 1. What already exists (evidence on Test, 2026-12-17 / 20)
- axe (serious / critical = 0) and no horizontal overflow at **360 / 768 / 1280 px** on: `/`, `/about`, `/academics`, `/admissions`, `/contact` (`public-site.spec`), `/notices`, `/news`, `/events`, `/gallery`, `/downloads` (`public-listings.spec`), `/verify` (`verify.spec`), the enquiry journey (`enquiries.spec`), ERP website screens (`website.spec`). Chromium desktop, Pixel 7 and iPhone 14 (WebKit) projects.
- Phase 8 security review: conditional GO, 0 Critical / 0 High (M-1, L-1, L-3 fixed; L-2 → KI-127).

## 2. Gaps the gate closes
| # | Gap | Work | Needs |
|---|---|---|---|
| G1 | No performance measurement (KI-113) | Lighthouse **mobile** preset on `/`, `/news` (a listing), `/admissions`, `/admissions/enquiry`: median of 3 runs against a local **production** build (`next build && next start`). Targets: Performance ≥ 90, Accessibility ≥ 95, Best Practices ≥ 90, SEO ≥ 90. Reports (HTML + JSON) saved under `docs/evidence/8d/` | **Dev dependency `lighthouse`** (Apache-2.0; no install script) — owner approval. The local server reads published CMS data from Test (reads only) — Test-run approval |
| G2 | Detail pages not in the axe sweep | Add `/news/[slug]`, `/events/[slug]`, `/notices/[slug]`, a CMS page, `/admissions/enquiry` (form, errors, success) to the 3-width axe + overflow sweep, using items the spec publishes itself (exact-id e2e ledger) | Test e2e run approval |
| G3 | Keyboard and focus | One spec: skip link, menu open / close with the keyboard, visible focus on every interactive element of the header, footer and the enquiry form, no keyboard trap; `prefers-reduced-motion` respected | Test e2e run approval |
| G4 | Firefox not covered (roadmap D3) | Add a Firefox project limited to the public specs and the enquiry journey | Test e2e run approval |
| G5 | Real-device check | Owner opens the public site on one Android phone and one iPhone (360–390 px) and ticks the checklist in §4 | Owner |
| G6 | Security delta | Short re-review of what changed since the Phase 8 review: the exact-id integration cleanup (tests only), the enquiry purge activation plan (B3), headers / CSP on a production build (`next start`) | — |
| G7 | Closure | `PHASE_8_CLOSURE_REVIEW.md`: evidence table, open items, owner sign-off | Owner sign-off |

Performance work only if G1 shows a score under target (likely candidates already known: first-request Neon wake-up ~0.5–1 s, image sizes on the home page). Fixes go through the normal offline gate.

## 3. Order
G6 and the G2 / G3 spec code are offline and can start now; G1 after the dependency approval; G2–G4 runs together in one approved Test e2e session (after the KI-118 regression, so the Test data are known clean); G5, then G7.

## 4. Real-device checklist (G5)
Home, a listing, a detail page, admissions, the enquiry form (submit once with synthetic data): text readable without zoom, no sideways scrolling, buttons easy to tap, menu works, map loads on Contact, no broken images.
