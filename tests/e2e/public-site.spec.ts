import { readFileSync } from "node:fs";
import { expect, test, type Browser, type BrowserContextOptions, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { E2E_CLIENT_IPS } from "./e2e-clients";
import { connectVerified, e2eEnv } from "./global-setup";

/**
 * Phase 8C-M1 — the public website frame and system pages on the Test branch.
 *   1. anonymous visits: home, about, academics, admissions, contact, verify — header (skip link, sign-in), footer
 *      (verify link), one h1, axe (serious / critical) and no horizontal overflow at 360 / 768 / 1280 px;
 *   2. draft → public: this run's admin adds a text section to Home — invisible publicly while a draft — then publishes
 *      the page, and an anonymous visitor sees it.
 * Database: writes only through the app as this run's account (ui-audit admin). The Home page edited in (2) must have
 * been created by that account (opening the Pages screen creates missing standard pages); if Test already has a Home
 * page made by anyone else, step 2 is SKIPPED so no content of others is changed. Those pages, their sections and the
 * snapshot are removed by global-teardown (exact ids: pages created by this run's accounts). Website settings (map,
 * social links) are not changed here. audit_log is never touched.
 * Runs once (desktop-chrome project): it sets its own viewport widths. PENDING owner approval to run on Test.
 */
test.skip(!process.env.E2E_DATABASE_URL, "PENDING: needs a seeded development/test database (E2E_DATABASE_URL)");

const creds = () => JSON.parse(readFileSync("playwright/.cache/e2e-credentials.json", "utf8"))["ui-audit"] as { admin: string; password: string };
const WIDTHS = [360, 768, 1280] as const;
const anon = (width: number): BrowserContextOptions => ({ viewport: { width, height: 800 }, isMobile: width < 1280, hasTouch: width < 1280, extraHTTPHeaders: { "x-forwarded-for": E2E_CLIENT_IPS["ui-audit"] } });
const RUN = `e2epub${Date.now().toString(36)}`;

async function checkPage(page: Page, label: string) {
  const axe = await new AxeBuilder({ page }).analyze();
  expect(axe.violations.filter((v) => v.impact === "serious" || v.impact === "critical").map((v) => v.id), `${label}: axe`).toEqual([]);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow, `${label}: horizontal overflow`).toBeLessThanOrEqual(0);
  await expect(page.locator("h1"), `${label}: one h1`).toHaveCount(1);
  await expect(page.locator("main#main"), `${label}: one main`).toHaveCount(1);
}

async function visit(browser: Browser, width: number, path: string, act: (p: Page) => Promise<void>) {
  const ctx = await browser.newContext(anon(width));
  try {
    const p = await ctx.newPage();
    const res = await p.goto(path);
    expect(res?.status(), path).toBe(200);
    await act(p);
  } finally {
    await ctx.close();
  }
}

test.describe("Phase 8C-M1 public site", () => {
  for (const path of ["/", "/about", "/academics", "/admissions", "/contact", "/verify"]) {
    test(`${path} renders at 360 / 768 / 1280 px with the site frame`, async ({ browser }, info) => {
      test.skip(info.project.name !== "desktop-chrome", "sets its own widths");
      for (const w of WIDTHS) {
        await visit(browser, w, path, async (p) => {
          await expect(p.getByRole("link", { name: "Skip to content" })).toBeAttached();
          await expect(p.getByRole("banner").getByRole("link", { name: "Parent & student login", exact: true })).toBeVisible();
          await expect(p.getByRole("contentinfo").getByRole("link", { name: "Verify a certificate or document" })).toBeVisible();
          expect(await p.content()).not.toMatch(/prisma|postgres(ql)?:\/\/|stack trace/i);
          await checkPage(p, `${path} ${w}`);
        });
      }
    });
  }

  test("a draft section is never public; after publishing, visitors see it", async ({ browser }, info) => {
    test.skip(info.project.name !== "desktop-chrome", "sets its own widths");
    const ctx = await browser.newContext({ viewport: { width: 360, height: 800 }, isMobile: true, hasTouch: true, extraHTTPHeaders: { "x-forwarded-for": E2E_CLIENT_IPS["ui-audit"] } });
    try {
      const p = await ctx.newPage();
      await p.goto("/login");
      await p.getByLabel("Username").fill(creds().admin);
      await p.getByLabel("Password", { exact: true }).fill(creds().password);
      await p.getByRole("button", { name: "Sign in" }).click();
      await p.waitForURL((u) => u.pathname.startsWith("/erp"));
      await p.goto("/erp/website/pages"); // creates any missing standard page (as this run's account)
      const homeHref = (await p.getByRole("link", { name: "Home" }).getAttribute("href"))!;
      const homeId = homeHref.split("/").pop()!;

      // Only edit a Home page this run created (read only check; never change content of others).
      const db = await connectVerified(e2eEnv());
      let ours = false;
      try {
        const r = await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM cms_page p JOIN "user" u ON u.id = p.created_by_id WHERE p.id = $1 AND u.username = $2 AND p.published_at IS NULL`, [homeId, creds().admin]);
        ours = r.rows[0]!.n === 1;
      } finally {
        await db.end();
      }
      test.skip(!ours, "Test already has a Home page made by someone else (or published): not changed by e2e");

      await p.goto(`${homeHref}/add?type=rich_text`);
      await p.getByLabel("Heading (optional)").fill(`${RUN} Welcome`);
      await p.getByLabel("Text").fill("**Synthetic** e2e text for the public home page.");
      await p.getByRole("button", { name: "Add section" }).click();
      await p.waitForURL((u) => u.pathname === homeHref);

      await visit(browser, 360, "/", async (v) => {
        await expect(v.getByText(`${RUN} Welcome`)).toHaveCount(0); // a draft is never public
      });

      await p.getByRole("button", { name: "Publish page" }).click();
      await expect(p.getByRole("status").filter({ hasText: /^Published\. It is on the website now\.$/ })).toBeVisible();

      for (const w of WIDTHS) {
        await visit(browser, w, "/", async (v) => {
          await expect(v.getByRole("heading", { name: `${RUN} Welcome` })).toBeVisible();
          await expect(v.getByText("Synthetic", { exact: true })).toBeVisible(); // **bold** rendered as text, not markup
          await checkPage(v, `published home ${w}`);
        });
      }
    } finally {
      await ctx.close();
    }
  });
});
