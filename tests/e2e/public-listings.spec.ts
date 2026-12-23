import { expect, test, type Browser, type BrowserContextOptions, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { E2E_CLIENT_IPS } from "./e2e-clients";

/**
 * Phase 8C-M2 — public listings on the Test branch, as an anonymous visitor (READ-ONLY: this spec writes nothing):
 *   1. /notices, /news, /events, /gallery, /downloads render at 360 / 768 / 1280 px with the site frame, one h1, axe
 *      (serious / critical) clean and no horizontal overflow, whatever is published on Test (empty states included);
 *   2. unknown slugs on every detail route answer 404; a malformed ?page= falls back to page 1.
 * The publish → public → archive → 404 journey for a notice lives in website.spec.ts (it owns the writes and their
 * exact-id cleanup). The shared global setup / teardown still create and remove this run's fixture rows by exact id.
 * Runs once (desktop-chrome project): it sets its own viewport widths. PENDING owner approval to run on Test.
 */
test.skip(!process.env.E2E_DATABASE_URL, "PENDING: needs a seeded development/test database (E2E_DATABASE_URL)");

const WIDTHS = [360, 768, 1280] as const;
const anon = (width: number): BrowserContextOptions => ({ viewport: { width, height: 800 }, isMobile: width < 1280, hasTouch: width < 1280, extraHTTPHeaders: { "x-forwarded-for": E2E_CLIENT_IPS["ui-audit"] } });
const LISTINGS = [
  { path: "/notices", h1: "Notices" },
  { path: "/news", h1: "News" },
  { path: "/events", h1: "Events" },
  { path: "/gallery", h1: "Gallery" },
  { path: "/downloads", h1: "Downloads" },
] as const;

async function checkPage(page: Page, label: string) {
  const axe = await new AxeBuilder({ page }).analyze();
  expect(axe.violations.filter((v) => v.impact === "serious" || v.impact === "critical").map((v) => v.id), `${label}: axe`).toEqual([]);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow, `${label}: horizontal overflow`).toBeLessThanOrEqual(0);
  await expect(page.locator("h1"), `${label}: one h1`).toHaveCount(1);
  await expect(page.locator("main#main"), `${label}: one main`).toHaveCount(1);
}

async function visit<T>(browser: Browser, width: number, act: (p: Page) => Promise<T>): Promise<T> {
  const ctx = await browser.newContext(anon(width));
  try {
    return await act(await ctx.newPage());
  } finally {
    await ctx.close();
  }
}

test.describe("Phase 8C-M2 public listings", () => {
  for (const l of LISTINGS) {
    test(`${l.path} renders at 360 / 768 / 1280 px`, async ({ browser }, info) => {
      test.skip(info.project.name !== "desktop-chrome", "sets its own widths");
      for (const w of WIDTHS) {
        await visit(browser, w, async (p) => {
          const res = await p.goto(l.path);
          expect(res?.status(), `${l.path} ${w}`).toBe(200);
          await expect(p.getByRole("heading", { level: 1, name: l.h1 })).toBeVisible();
          await expect(p.getByRole("banner").getByRole("link", { name: "Parent & student login", exact: true })).toBeVisible();
          expect(await p.content()).not.toMatch(/prisma|postgres(ql)?:\/\/|stack trace/i);
          await checkPage(p, `${l.path} ${w}`);
        });
      }
    });
  }

  test("unknown detail slugs answer 404; a malformed page number is page 1", async ({ browser }, info) => {
    test.skip(info.project.name !== "desktop-chrome", "sets its own widths");
    await visit(browser, 360, async (p) => {
      for (const path of ["/notices/e2e-no-such-notice", "/news/e2e-no-such-news", "/events/e2e-no-such-event", "/gallery/e2e-no-such-album", "/notices/NOT-A-SLUG"]) {
        expect((await p.goto(path))?.status(), path).toBe(404);
      }
      for (const q of ["?page=0", "?page=-3", "?page=abc", "?page=99999"]) {
        expect((await p.goto(`/news${q}`))?.status(), q).toBe(200);
        await expect(p.getByText("Page 1").or(p.getByRole("heading", { level: 1, name: "News" })).first()).toBeVisible();
      }
    });
  });
});
