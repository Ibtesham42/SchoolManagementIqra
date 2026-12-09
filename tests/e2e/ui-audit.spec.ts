import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Browser, type BrowserContextOptions, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { E2E_CLIENT_IPS } from "./e2e-clients";
import { connectVerified, e2eEnv } from "./global-setup";

/**
 * KI-031 — automated browser UI audit (owner decision D1, 2026-12-06). Opens EVERY ERP and portal page (discovered
 * from src/app/{erp,portal}/**\/page.tsx, so a new page is audited automatically) at 360, 768 and 1280 px and checks:
 *   1. it renders: HTTP status < 400 and no error / not-found / not-permitted screen (the audit users may open all);
 *   2. accessibility: no serious or critical axe violations (same standard as the other specs);
 *   3. no horizontal overflow (document wider than the viewport);
 *   4. touch targets ≥ 44 × 44 px at 360 and 768 px (touch emulation, coarse pointer; UI_UX_GUIDELINES — at 1280 px a
 *      mouse is assumed and compact controls are allowed). Exempt: inline links inside running text (WCAG 2.5.8),
 *      hidden / screen-reader-only elements. A checkbox or radio counts by its label's box.
 * A full-page screenshot per page and width is saved to ui-audit/<width>/ (git-ignored) for manual review, and every
 * finding to ui-audit/report.json. Runs once (desktop-chrome project) — the widths are set here. Read-only: the record
 * ids for dynamic pages are read with SELECT on the verified e2e database; nothing is written by this spec.
 */
test.skip(!process.env.E2E_DATABASE_URL, "PENDING: needs a seeded development/test database (E2E_DATABASE_URL)");

const WIDTHS = [360, 768, 1280] as const;
const OUT = "ui-audit";
const APP = join(process.cwd(), "src", "app");

type Finding = { route: string; url: string; width: number; check: "render" | "axe" | "overflow" | "touch" | "id"; detail: string };
const FINDINGS_DIR = join(OUT, "findings"); // one JSON file per page (global-setup clears it); report.json is built from it
const slug = (url: string) => (url.replace(/^\//, "").replace(/[^a-z0-9]+/gi, "_") || "root").slice(0, 120);
function record(route: string, url: string, list: Finding[]) {
  mkdirSync(FINDINGS_DIR, { recursive: true });
  writeFileSync(join(FINDINGS_DIR, slug(url) + ".json"), JSON.stringify({ route, url, findings: list }));
}
const statSyncSafe = (path: string) => {
  try {
    return statSync(path);
  } catch {
    return null;
  }
};

/** Every page.tsx under src/app/<area>, as a route pattern ("(group)" segments dropped). */
function discover(area: "erp" | "portal"): string[] {
  const out: string[] = [];
  const walk = (dir: string, segs: string[]) => {
    for (const name of readdirSync(dir)) {
      const full = join(dir, name);
      if (statSync(full).isDirectory()) walk(full, /^\(.*\)$/.test(name) ? segs : [...segs, name]);
      else if (name === "page.tsx") out.push("/" + segs.join("/"));
    }
  };
  walk(join(APP, area), [area]);
  return out.sort();
}

/** Read-only lookups of an existing record for each dynamic page (Test holds synthetic data only). */
const ERP_IDS: Record<string, string> = {
  "/erp/academic/exams/[id]": `SELECT id FROM examination ORDER BY id LIMIT 1`,
  "/erp/academic/exams/[id]/results": `SELECT id FROM examination ORDER BY id LIMIT 1`,
  "/erp/admissions/[id]": `SELECT id FROM admission_application ORDER BY id LIMIT 1`,
  "/erp/admissions/[id]/edit": `SELECT id FROM admission_application ORDER BY id LIMIT 1`,
  "/erp/fees/collect/[studentId]": `SELECT student_id AS id FROM fee_invoice ORDER BY id LIMIT 1`,
  "/erp/fees/receipts/[id]": `SELECT id FROM fee_payment ORDER BY id LIMIT 1`,
  "/erp/fees/students/[id]": `SELECT student_id AS id FROM fee_invoice ORDER BY id LIMIT 1`,
  "/erp/hr/employees/[id]": `SELECT id FROM employee WHERE deleted_at IS NULL ORDER BY id LIMIT 1`,
  "/erp/hr/employees/[id]/edit": `SELECT id FROM employee WHERE deleted_at IS NULL ORDER BY id LIMIT 1`,
  "/erp/hr/employees/[id]/status": `SELECT id FROM employee WHERE deleted_at IS NULL ORDER BY id LIMIT 1`,
  "/erp/notices/[id]": `SELECT id FROM notice ORDER BY id LIMIT 1`,
  "/erp/notices/manage/[id]": `SELECT id FROM notice ORDER BY id LIMIT 1`,
  "/erp/notices/manage/[id]/edit": `SELECT id FROM notice ORDER BY id LIMIT 1`,
  "/erp/payroll/runs/[id]": `SELECT id FROM payroll_run ORDER BY id LIMIT 1`,
  "/erp/payroll/salaries/[employeeId]": `SELECT employee_id AS id FROM employee_salary ORDER BY id LIMIT 1`,
  "/erp/payroll/slips/[id]": `SELECT id FROM payroll_slip ORDER BY id LIMIT 1`,
  "/erp/roles/[id]": `SELECT id FROM role WHERE key = 'SCHOOL_ADMIN'`,
  "/erp/staff-attendance/staff/[id]": `SELECT id FROM employee WHERE deleted_at IS NULL ORDER BY id LIMIT 1`,
  "/erp/students/[id]": `SELECT id FROM student WHERE deleted_at IS NULL ORDER BY id LIMIT 1`,
  "/erp/students/[id]/edit": `SELECT id FROM student WHERE deleted_at IS NULL ORDER BY id LIMIT 1`,
  "/erp/students/[id]/guardians": `SELECT id FROM student WHERE deleted_at IS NULL ORDER BY id LIMIT 1`,
  "/erp/students/[id]/status": `SELECT id FROM student WHERE deleted_at IS NULL ORDER BY id LIMIT 1`,
  "/erp/students/registration/[sectionId]": `SELECT id FROM section ORDER BY id LIMIT 1`,
  // Not a dynamic segment, but the page needs ?es=<exam subject>&section=<section of that class> (returned as a query string).
  "/erp/academic/marks/sheet": `SELECT 'es=' || es.id || '&section=' || s.id AS id FROM exam_subject es JOIN class_subject cs ON cs.id = es.class_subject_id
     JOIN section s ON s.class_id = cs.class_id AND s.academic_session_id = es.academic_session_id ORDER BY es.id, s.id LIMIT 1`,
  // Phase 7A-M6: the e2e transport fixture (portal-fixture enrollFixtureChild) — fixture rows only (M6 review L-3).
  "/erp/transport/vehicles/[id]": `SELECT id FROM transport_vehicle WHERE id ~ '^e2e[0-9a-f]{20}$' AND label LIKE 'E2E Audit Bus %' AND deleted_at IS NULL ORDER BY id LIMIT 1`,
  "/erp/transport/vehicles/[id]/edit": `SELECT id FROM transport_vehicle WHERE id ~ '^e2e[0-9a-f]{20}$' AND label LIKE 'E2E Audit Bus %' AND deleted_at IS NULL ORDER BY id LIMIT 1`,
  "/erp/transport/crew/[id]": `SELECT id FROM transport_crew WHERE id ~ '^e2e[0-9a-f]{20}$' AND external_name LIKE 'E2E Audit Attendant %' ORDER BY id LIMIT 1`,
  "/erp/transport/routes/[id]": `SELECT id FROM transport_route WHERE id ~ '^e2e[0-9a-f]{20}$' AND name LIKE 'E2E Audit Route %' ORDER BY id LIMIT 1`,
  "/erp/transport/routes/[id]/manifest": `SELECT id FROM transport_route WHERE id ~ '^e2e[0-9a-f]{20}$' AND name LIKE 'E2E Audit Route %' ORDER BY id LIMIT 1`,
  "/erp/users/[id]": `SELECT id FROM "user" WHERE deleted_at IS NULL AND username NOT LIKE 'e2e-%' ORDER BY id LIMIT 1`,
};
const PORTAL_IDS: Record<string, string> = {
  // A notice a parent can open: live (published, started, not expired) and school-wide for a parent audience.
  "/portal/notices/[id]": `SELECT n.id FROM notice n JOIN academic_session a ON a.id = n.academic_session_id
     WHERE n.status = 'PUBLISHED' AND n.scope = 'SCHOOL' AND n.audience IN ('FAMILIES','PARENTS','ALL') AND n.publish_at <= now()
       AND (n.expires_at > now() OR (n.expires_at IS NULL AND a.end_date >= current_date)) ORDER BY n.id LIMIT 1`,
};

type Creds = { admin: string; password: string; portal: { username: string; ownStudentId: string } };
const creds = (): Creds => JSON.parse(readFileSync("playwright/.cache/e2e-credentials.json", "utf8"))["ui-audit"];

async function resolveIds(queries: Record<string, string>): Promise<Record<string, string | null>> {
  const client = await connectVerified(e2eEnv()); // same Test-only guard as setup / teardown
  const ids: Record<string, string | null> = {};
  try {
    await client.query("BEGIN READ ONLY");
    for (const [route, sql] of Object.entries(queries)) ids[route] = (await client.query<{ id: string }>(sql)).rows[0]?.id ?? null;
    await client.query("ROLLBACK");
  } finally {
    await client.end();
  }
  return ids;
}

const contextFor = (width: number, state: string): BrowserContextOptions => ({
  storageState: state,
  viewport: { width, height: 800 },
  isMobile: width < 1280,
  hasTouch: width < 1280,
  extraHTTPHeaders: { "x-forwarded-for": E2E_CLIENT_IPS["ui-audit"] },
});

async function signIn(browser: Browser, username: string, password: string, statePath: string) {
  // Once per run: a failed test restarts the worker and re-runs beforeAll, so reuse the saved session (global-setup
  // deletes these files at the start of every run) instead of signing in again (login rate limit).
  if (statSyncSafe(statePath)) return;
  const ctx = await browser.newContext({ extraHTTPHeaders: { "x-forwarded-for": E2E_CLIENT_IPS["ui-audit"] } });
  const page = await ctx.newPage();
  await page.goto("/login");
  await page.getByLabel("Username").fill(username);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL((u) => u.pathname.startsWith("/erp") || u.pathname.startsWith("/portal"));
  await ctx.storageState({ path: statePath });
  await ctx.close();
}

/** Touch targets smaller than 44 × 44 px (runs in the page). */
function smallTargets(): string[] {
  const SEL = 'a[href], button, input:not([type="hidden"]), select, textarea, summary, [role="button"], [role="link"], [role="tab"], [role="checkbox"], [role="switch"], [role="combobox"], [role="menuitem"]';
  const out: string[] = [];
  const visible = (el: Element) => {
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) return false;
    if (el.closest('[aria-hidden="true"], [inert]')) return false;
    const cs = getComputedStyle(el);
    if (cs.visibility === "hidden" || cs.display === "none") return false;
    if (cs.position === "absolute" && (cs.clip === "rect(0px, 0px, 0px, 0px)" || (r.width <= 1 && r.height <= 1))) return false; // sr-only
    return true;
  };
  const inlineInText = (el: Element) => {
    if (el.tagName !== "A") return false;
    if (getComputedStyle(el).display !== "inline") return false;
    const parent = el.parentElement;
    if (!parent) return false;
    const pd = getComputedStyle(parent).display;
    return !/flex|grid/.test(pd) && (parent.textContent ?? "").trim().length > (el.textContent ?? "").trim().length + 3;
  };
  for (const el of Array.from(document.querySelectorAll(SEL))) {
    if (!visible(el) || inlineInText(el)) continue;
    let box = el.getBoundingClientRect();
    // A checkbox, radio or switch (native, or a Radix <button role=checkbox> with <label for>) is tapped through its
    // label too: measure the control and its label(s) together.
    const toggle = (el instanceof HTMLInputElement && (el.type === "checkbox" || el.type === "radio")) || /^(checkbox|switch|radio)$/.test(el.getAttribute("role") ?? "");
    const labels = toggle && (el instanceof HTMLInputElement || el instanceof HTMLButtonElement) ? Array.from(el.labels ?? []) : [];
    for (const l of labels) {
      const r = l.getBoundingClientRect();
      const left = Math.min(box.left, r.left), top = Math.min(box.top, r.top);
      box = new DOMRect(left, top, Math.max(box.right, r.right) - left, Math.max(box.bottom, r.bottom) - top);
    }
    if (box.height < 43.5 || box.width < 43.5) {
      const name = (el.getAttribute("aria-label") ?? (el.textContent ?? "").trim() ?? "").replace(/\s+/g, " ").slice(0, 40) || (el as HTMLInputElement).name || "";
      out.push(`${el.tagName.toLowerCase()}${el.getAttribute("role") ? `[role=${el.getAttribute("role")}]` : ""} "${name}" ${Math.round(box.width)}×${Math.round(box.height)}`);
    }
  }
  return Array.from(new Set(out));
}

/** Elements that stick out to the right of the viewport (runs in the page). */
function overflow(): { by: number; culprits: string[] } {
  const doc = document.documentElement;
  const by = doc.scrollWidth - doc.clientWidth;
  if (by <= 1) return { by: 0, culprits: [] };
  const culprits: string[] = [];
  for (const el of Array.from(document.querySelectorAll("body *"))) {
    const r = el.getBoundingClientRect();
    if (r.right > doc.clientWidth + 1 && r.width > 0 && !el.closest('[aria-hidden="true"]')) {
      const cls = (el.getAttribute("class") ?? "").split(/\s+/).slice(0, 3).join(".");
      culprits.push(`${el.tagName.toLowerCase()}${cls ? "." + cls : ""} (right ${Math.round(r.right)})`);
      if (culprits.length >= 5) break;
    }
  }
  return { by, culprits };
}

const ERROR_SCREENS = ["Page not found", "The service is temporarily unavailable", "You don't have access to this page"];

async function auditPage(browser: Browser, route: string, url: string, statePath: string) {
  const findings: Finding[] = [];
  for (const width of WIDTHS) {
    const ctx = await browser.newContext(contextFor(width, statePath));
    const page: Page = await ctx.newPage();
    const add = (check: Finding["check"], detail: string) => findings.push({ route, url, width, check, detail });
    try {
      const res = await page.goto(url, { waitUntil: "load" });
      await page.waitForLoadState("networkidle").catch(() => undefined);
      const status = res?.status() ?? 0;
      const h1 = (await page.locator("h1").allInnerTexts()).join(" | ");
      const onLogin = new URL(page.url()).pathname === "/login";
      if (status >= 400 || onLogin || ERROR_SCREENS.some((t) => h1.includes(t))) add("render", `status ${status}${onLogin ? ", sent to /login" : ""}${h1 ? `, h1: ${h1}` : ""}`);

      const axe = await new AxeBuilder({ page }).analyze();
      for (const v of axe.violations.filter((x) => x.impact === "serious" || x.impact === "critical")) add("axe", `${v.id} (${v.impact}): ${v.nodes.length} node(s) — ${v.nodes[0]?.target.join(" ")}`);

      const o = await page.evaluate(overflow);
      if (o.by > 0) add("overflow", `${o.by}px wider than the viewport; ${o.culprits.join("; ")}`);

      if (width < 1280) {
        const coarse = await page.evaluate(() => matchMedia("(pointer: coarse)").matches);
        if (!coarse) add("touch", "touch emulation did not give a coarse pointer — target sizes not checked");
        else for (const t of await page.evaluate(smallTargets)) add("touch", t);
      }
      const file = join(OUT, String(width), `${slug(url)}.png`);
      mkdirSync(join(OUT, String(width)), { recursive: true });
      await page.screenshot({ path: file, fullPage: true });
    } finally {
      await ctx.close();
    }
  }
  record(route, url, findings);
  expect.soft(findings.map((f) => `${f.width}px ${f.check}: ${f.detail}`), `UI audit findings for ${route}`).toEqual([]);
}

test.describe("KI-031 UI audit", () => {
  // Not serial: every page is audited even when others have findings (each test records its own file).
  test.beforeEach(({}, info) => {
    test.skip(info.project.name !== "desktop-chrome", "the audit sets its own viewport widths; it runs once");
    test.setTimeout(150_000); // three widths × (load + axe + screenshot) per page against the remote Test branch
  });

  test.afterAll(() => {
    if (!statSyncSafe(FINDINGS_DIR)) return;
    const pages = readdirSync(FINDINGS_DIR).map((f) => JSON.parse(readFileSync(join(FINDINGS_DIR, f), "utf8")) as { route: string; url: string; findings: Finding[] });
    const findings = pages.flatMap((x) => x.findings);
    const visited = pages.map((x) => ({ route: x.route, url: x.url }));
    const byCheck = findings.reduce<Record<string, number>>((a, f) => ((a[f.check] = (a[f.check] ?? 0) + 1), a), {});
    writeFileSync(join(OUT, "report.json"), JSON.stringify({ at: new Date().toISOString(), pages: visited.length, widths: WIDTHS, byCheck, findings }, null, 2));
  });

  test.describe("ERP pages (Super Admin)", () => {
    const routes = discover("erp");
    let ids: Record<string, string | null> = {};
    const state = "playwright/.cache/ui-audit-admin.json";
    test.beforeAll(async ({ browser }, info) => {
      if (info.project.name !== "desktop-chrome") return;
      ids = await resolveIds(ERP_IDS);
      await signIn(browser, creds().admin, creds().password, state);
    });
    for (const route of routes) {
      test(`ERP ${route}`, async ({ browser }) => {
        let url = route;
        if (route.includes("[") || route in ERP_IDS) {
          const id = ids[route];
          if (!id) {
            record(route, route, [{ route, url: route, width: 0, check: "id", detail: "no record on Test to open this page with (no lookup, or the table is empty)" }]);
            expect.soft(id, `no record id for ${route}`).toBeTruthy();
            return;
          }
          url = route.includes("[") ? route.replace(/\[[^\]]+\]/, encodeURIComponent(id)) : `${route}?${id}`;
        }
        await auditPage(browser, route, url, state);
      });
    }
  });

  test.describe("Portal pages (parent)", () => {
    const routes = discover("portal");
    let ids: Record<string, string | null> = {};
    const state = "playwright/.cache/ui-audit-parent.json";
    test.beforeAll(async ({ browser }, info) => {
      if (info.project.name !== "desktop-chrome") return;
      ids = await resolveIds(PORTAL_IDS);
      await signIn(browser, creds().portal.username, creds().password, state);
    });
    for (const route of routes) {
      test(`Portal ${route}`, async ({ browser }) => {
        let url = route.replace("[studentId]", encodeURIComponent(creds().portal.ownStudentId));
        if (url.includes("[")) {
          const id = ids[route];
          if (!id) {
            record(route, route, [{ route, url: route, width: 0, check: "id", detail: "no record on Test to open this page with" }]);
            expect.soft(id, `no record id for ${route}`).toBeTruthy();
            return;
          }
          url = url.replace(/\[[^\]]+\]/, encodeURIComponent(id));
        }
        await auditPage(browser, route, url, state);
      });
    }
  });
});
