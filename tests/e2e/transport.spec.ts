import { readFileSync, statSync } from "node:fs";
import { expect, test, type Browser, type BrowserContextOptions, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { E2E_CLIENT_IPS } from "./e2e-clients";
import { connectVerified, e2eEnv } from "./global-setup";

/**
 * Phase 7A-M6 journey (PHASE_7_PLAN 7A-M6): allocate a student to a route through the UI at 360 px, then see the
 * transport charge on the fees "Extra charges" page at 360 / 768 / 1280 px — axe (serious / critical) clean and no
 * horizontal overflow at each width. Uses the ui-audit family's child and the transport fixture of
 * portal-fixture.enrollFixtureChild (route, stop, fare 500, one un-invoiced installment); everything written here is
 * removed by global-teardown (this run's fixture students). Runs once (desktop-chrome project): it sets its own viewport widths.
 */
test.skip(!process.env.E2E_DATABASE_URL, "PENDING: needs a seeded development/test database (E2E_DATABASE_URL)");

type Creds = { admin: string; password: string; portal: { ownStudentId: string } };
const creds = (): Creds => JSON.parse(readFileSync("playwright/.cache/e2e-credentials.json", "utf8"))["ui-audit"];
const STATE = "playwright/.cache/transport-admin.json";
const ctxFor = (width: number): BrowserContextOptions => ({
  storageState: STATE,
  viewport: { width, height: 800 },
  isMobile: width < 1280,
  hasTouch: width < 1280,
  extraHTTPHeaders: { "x-forwarded-for": E2E_CLIENT_IPS["ui-audit"] },
});

async function signIn(browser: Browser) {
  try {
    statSync(STATE);
    return; // a retry reuses the session (login rate limit)
  } catch {
    /* first run */
  }
  const ctx = await browser.newContext({ extraHTTPHeaders: { "x-forwarded-for": E2E_CLIENT_IPS["ui-audit"] } });
  const page = await ctx.newPage();
  await page.goto("/login");
  await page.getByLabel("Username").fill(creds().admin);
  await page.getByLabel("Password", { exact: true }).fill(creds().password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL((u) => u.pathname.startsWith("/erp"));
  await ctx.storageState({ path: STATE });
  await ctx.close();
}

async function checkPage(page: Page, label: string) {
  const axe = await new AxeBuilder({ page }).analyze();
  expect(axe.violations.filter((v) => v.impact === "serious" || v.impact === "critical").map((v) => v.id), `${label}: axe`).toEqual([]);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow, `${label}: horizontal overflow`).toBeLessThanOrEqual(0);
}

test.describe("Transport journey (7A-M6)", () => {
  let f: { sessionId: string; studentCode: string; fullName: string; routeId: string; stopId: string };

  test.beforeAll(async ({ browser }, info) => {
    if (info.project.name !== "desktop-chrome") return;
    const client = await connectVerified(e2eEnv()); // the same target guard as setup / teardown (Test only under test:e2e:test); read only
    try {
      await client.query("BEGIN READ ONLY");
      const { rows } = await client.query<{ session_id: string; student_code: string; full_name: string; route_id: string; stop_id: string }>(
        `SELECT s.admitted_session_id AS session_id, s.student_code, s.full_name, r.id AS route_id, st.id AS stop_id
           FROM student s JOIN transport_route r ON r.academic_session_id = s.admitted_session_id AND r.name LIKE 'E2E Audit Route %'
           JOIN transport_stop st ON st.route_id = r.id WHERE s.id = $1`,
        [creds().portal.ownStudentId],
      );
      await client.query("ROLLBACK");
      expect(rows, "transport fixture").toHaveLength(1);
      const r = rows[0]!;
      f = { sessionId: r.session_id, studentCode: r.student_code, fullName: r.full_name, routeId: r.route_id, stopId: r.stop_id };
    } finally {
      await client.end();
    }
    await signIn(browser);
  });

  test("allocate at 360 px, then the transport charge is listed at 360 / 768 / 1280 px", async ({ browser }, info) => {
    test.skip(info.project.name !== "desktop-chrome", "sets its own viewport widths; runs once");
    test.setTimeout(180_000);
    const mobile = await browser.newContext(ctxFor(360));
    const page = await mobile.newPage();
    await page.goto(`/erp/transport/allocations?session=${f.sessionId}&q=${encodeURIComponent(f.studentCode)}`);
    await expect(page.getByText(f.fullName).first()).toBeVisible();
    // The form is inside a collapsed "Allocate transport" disclosure on the search result: open it like a user would.
    await page.locator("summary", { hasText: "Allocate transport" }).first().click();
    await page.getByLabel("Route").first().selectOption(f.routeId);
    await page.getByLabel("Stop").first().selectOption(f.stopId);
    await page.getByLabel("From").first().fill("2030-06-01");
    await checkPage(page, "allocations 360");
    await page.locator('form button[type="submit"]', { hasText: "Allocate transport" }).first().click();
    // 7A-M6 fix: the result is announced on the page (the form itself is replaced once the student has transport).
    await expect(page.getByRole("status").filter({ hasText: "Transport allocated." })).toContainText("Transport charges: 1 added, 0 removed", { timeout: 30_000 });
    await expect(page.getByText(/since 1 Jun 2030/)).toBeVisible();
    await checkPage(page, "allocations after allocate 360");
    await mobile.close();

    for (const width of [360, 768, 1280]) {
      const ctx = await browser.newContext(ctxFor(width));
      const p = await ctx.newPage();
      await p.goto(`/erp/fees/charges?session=${f.sessionId}`);
      const row = p.getByRole("listitem").filter({ hasText: f.studentCode });
      await expect(row, `charge row at ${width}`).toHaveCount(1);
      await expect(row.getByText("Transport", { exact: true })).toBeVisible();
      await expect(row.getByText("₹500.00")).toBeVisible();
      await checkPage(p, `fees charges ${width}`);
      await ctx.close();
    }
  });
});
