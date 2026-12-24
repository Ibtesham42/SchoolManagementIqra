# UI/UX Guidelines

## Principles

1. **Mobile-first, not mobile-shrunk.** Design at 360×640 first, then enhance at `md` (768) and `lg` (1024). Staff mark attendance and collect fees on phones.
2. **Task-first screens.** Each ERP page answers "what does this user need to do now?" — primary action visible without scrolling.
3. **Accessible by default.** WCAG 2.2 AA: contrast ≥ 4.5:1, visible focus, labels on every input, keyboard-operable, `aria-live` for async results, reduced-motion respected.
4. **Branding from settings.** Primary colour, logo and school name come from `SchoolSetting.branding`; components use CSS variables, never hard-coded brand colours.

## Layout

| Surface | Mobile (< 768) | Desktop (≥ 1024) |
|---|---|---|
| Public nav | Sticky header, hamburger → full-height sheet, large tap targets, "Admissions" CTA pinned | Horizontal menu with dropdowns |
| ERP nav | Bottom tab bar (4 role-specific shortcuts + "More") and slide-over sidebar | Collapsible left sidebar grouped by module |
| Lists/tables | Card list (key fields + status badge + overflow menu), filters in a bottom sheet | Data table with sticky header, column visibility, bulk-select |
| Forms | Single column, multi-step with progress for long forms (admission = 5 steps), sticky bottom "Save / Next" bar | Two columns where fields are short; same steps |
| Detail pages | Tabs become a scrollable segmented control | Tabs |
| Dialogs | Bottom sheets | Centered dialogs |

## Implementation notes (Phase 1)

- shadcn/ui CLI 4.23, style `radix-nova`, Radix primitives, lucide icons, `cn` class merger (official shadcn package). Components live in `src/components/ui` (owned code); ERP building blocks in `src/components/erp` (`TextField`, `FormStatus`, `SubmitButton`, `PageHeader`, `ConfirmAction`, `OneTimeSecret`, `NotPermitted`, navigation).
- Touch sizing was changed from the shadcn defaults: buttons, inputs and select triggers are 44 px tall below `sm` (640 px) and compact (36 px) above. Checkbox hit areas are enlarged via the component's `after:` inset.
- Colour: `--destructive` set to red-700 (6.5:1 on white). The shadcn default red-600 measured 4.49:1 and failed WCAG AA for error text (found by axe).
- Fonts: system font stack only — no web-font download at build or run time (works offline, no third-party requests).
- Native `<select>` is used for the permission scope editor (accessible, uses the phone's own picker, works with plain form posts).

## Components (shadcn/ui on Radix)

Button, Input, Select, Combobox (searchable, async), DatePicker (keyboard input allowed — DOB entry by typing), Dialog/Sheet, Tabs, Table + `ResponsiveDataView`, Badge, Toast, Skeleton, EmptyState, FileUpload (camera capture on mobile via `accept="image/*" capture`), ConfirmDialog for destructive actions (type-to-confirm for bulk/finalize).

## Interaction rules

- Touch targets ≥ 44×44 px; 8 px minimum spacing between targets.
- Attendance marking: default all Present, tap to cycle status, one "Submit" — designed for one-handed use.
- Every mutation gives feedback (toast) and is optimistic only when safely reversible.
- Destructive or irreversible actions (finalize roll numbers, approve payroll, cancel receipt) show what will change and require confirmation.
- Empty states explain what to do next; loading uses skeletons, not spinners, for lists.
- Money displayed in `en-IN` format (₹1,23,456.00); dates in `DD MMM YYYY`.
- Masked sensitive fields show `XXXX-XXXX-1234` with a "Reveal" button (permission-gated, audited).

## Public website

- Hero with optimized campus image (`next/image`, AVIF/WebP, responsive `sizes`), LCP < 2.5 s on 4G.
- Section order and visibility come from CMS; each section type is a self-contained component with a Zod content schema.
- Google Maps via lazy-loaded iframe (click-to-load on mobile to save data).
- Chatbot: floating button bottom-right, opens full-screen sheet on mobile.

## Print & PDF

ID cards: CR80 (85.6 × 54 mm), 10 per A4 with crop marks. Certificates/receipts: A4 portrait with school letterhead from settings. Receipts also offer A5 / thermal-80mm variants (configurable).

## Public website (2026-12-23)

- Theme: `.site` in `src/app/globals.css` overrides the shared tokens for the public pages and family sign-in only; `.erp-side` is the ERP sidebar. Do not hard-code colours in components.
- `--site-accent` is for marks on navy or beside a heading, never for text on white. Navy bands carry `on-navy` so focus rings stay visible.
- Lists of posts and downloads are ruled lists; photos keep a fixed ratio so nothing moves while loading. Page grids use `grid-cols-1` so a long word wraps.
- Text about the school comes from settings or published CMS content only. The default home page leaves out any part with nothing published.
- Check at 320, 375, 390, 430, 768, 1024 and 1440 px.

## Staff area (2026-12-24)

- Theme: `:root:has(.erp)` in `src/app/globals.css` (set on the root so dialogs and sheets match). `canvas` is the page background; panels are white. `.erp-side` is the navy sidebar and sign-in panel; `erp-mark` (marigold) is only for marks on navy.
- Shared defaults for panels, tables, table links and tab bars sit in the base layer under `.erp main`; a utility class on an element wins. Don't repeat them per page.
- Menu headings come from `NAV_GROUPS` in `components/erp/nav-items.ts`: add a new item there too (a unit test fails otherwise).
- Home page: `getDashboardSummary` asks for a number only when the user holds its permission. The setup steps show only to those who can do them, until the school has staff and students.

## Public website (2026-12-24)

- Home without a photo: `SchoolScene`, a decorative SVG; only the name on the board is real. The cover of the newest published album replaces it. Never use stock photos as if they showed the school.
- Colours under `.site`: school-board blue for text and buttons, `sky-band` behind titles, bus yellow only as a fill with dark text, green only for the notice board.
- Type: Baloo 2 (headings) and Mukta (text), files in `src/assets/fonts` (OFL), declared in `src/app/site-fonts.css`. No request to Google.
- A section with nothing to show is left out, heading included.
- Page shapes live in `cms-page-view.tsx` (letter, articles) and `page-sections.tsx` (`layout`): Facilities uses one Banner section per facility (photo + text), Academics and Our staff use Highlights (title + text).
- Photos go through `SiteImage` (srcset from `?w=`), never Next's image optimiser: an unpublished photo must disappear at once.
- No `loading.tsx` under `(public)`: streaming would turn the 404 of an unpublished item into a 200. Menu links show a small ring instead (`LinkPending`).
- An empty page says so in one sentence and links to pages that help (`NextSteps`).
