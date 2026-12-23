import { readFileSync, statSync } from "node:fs";
import { expect, test, type Browser, type BrowserContextOptions, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { E2E_CLIENT_IPS } from "./e2e-clients";
import { connectVerified, e2eEnv } from "./global-setup";

/**
 * Phase 8D G2 — public DETAIL pages on the Test branch, which the listing sweep (public-listings.spec.ts) can't reach
 * because it publishes nothing:
 *   1. this run's admin publishes one NEWS item, one EVENT and one NOTICE through the ERP screens (360 px);
 *   2. an anonymous visitor opens each item's public page from its listing, at 360 / 768 / 1280 px: 200, one h1 (the
 *      title), one main, the site frame, the rendered markup, axe (serious / critical) clean, no horizontal overflow,
 *      no internal error text;
 *   3. the public /assistant page renders at the three widths (on or off — whichever the settings say) with the same
 *      checks.
 * (The enquiry form at three widths is covered by enquiries.spec.ts; standard CMS pages by public-site.spec.ts.)
 * Cleanup (owner rule after KI-125): only the post ids this run captured from the ERP URLs, ownership (created by this
 * run's e2e account, exact run-unique title) proven in the same statement, one transaction rolled back on any count difference; audit_log is
 * never touched. Runs once (desktop-chrome project): it sets its own widths. PENDING owner approval to run on Test.
 */
test.skip(!process.env.E2E_DATABASE_URL, "PENDING: needs a seeded development/test database (E2E_DATABASE_URL)");

const creds = () => JSON.parse(readFileSync("playwright/.cache/e2e-credentials.json", "utf8"))["ui-audit"] as { admin: string; password: string };
const STATE = "playwright/.cache/public-details-admin.json";
const WIDTHS = [360, 768, 1280] as const;
const IP = E2E_CLIENT_IPS["ui-audit"];
const RUN = `e2edet${Date.now().toString(36)}`;
const created: string[] = [];

const KINDS = [
  { kind: "NEWS", listing: "/news", title: `${RUN} Synthetic news` },
  { kind: "EVENT", listing: "/events", title: `${RUN} Synthetic event` },
  { kind: "NOTICE", listing: "/notices", title: `${RUN} Synthetic notice` },
] as const;

const adminCtx = (width: number): BrowserContextOptions => ({ storageState: STATE, viewport: { width, height: 800 }, isMobile: width < 1280, hasTouch: width < 1280, extraHTTPHeaders: { "x-forwarded-for": IP } });
const anonCtx = (width: number): BrowserContextOptions => ({ viewport: { width, height: 800 }, isMobile: width < 1280, hasTouch: width < 1280, extraHTTPHeaders: { "x-forwarded-for": IP } });

async function signIn(browser: Browser) {
  try {
    statSync(STATE);
    return;
  } catch {
    /* first run */
  }
  const ctx = await browser.newContext({ extraHTTPHeaders: { "x-forwarded-for": IP } });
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
  await expect(page.locator("h1"), `${label}: one h1`).toHaveCount(1);
  await expect(page.locator("main#main"), `${label}: one main`).toHaveCount(1);
  expect(await page.content(), `${label}: no internal error text`).not.toMatch(/prisma|postgres(ql)?:\/\/|stack trace/i);
}

async function withPage<T>(browser: Browser, opts: BrowserContextOptions, act: (p: Page) => Promise<T>): Promise<T> {
  const ctx = await browser.newContext(opts);
  try {
    return await act(await ctx.newPage());
  } finally {
    await ctx.close();
  }
}

const recordPath = /^\/erp\/website\/posts\/(?!new$)([A-Za-z0-9]+)$/;
const PUBLISHED = /^Published\. It is on the website now\.$/;

/** Creates and publishes one post through the ERP screens; returns nothing (the visitor finds it by title). */
async function publish(browser: Browser, k: (typeof KINDS)[number]) {
  await withPage(browser, adminCtx(360), async (p) => {
    await p.goto(`/erp/website/posts/new?kind=${k.kind}`);
    await p.getByLabel("Title").fill(k.title);
    await p.getByLabel("Short summary (optional)").fill("Synthetic summary for the detail page check.");
    await p.getByLabel("Text").fill("## Synthetic heading\n\n**Synthetic** e2e text with a list:\n\n- first item\n- second item");
    if (k.kind === "EVENT") {
      const d = new Date(Date.now() + 14 * 86_400_000);
      const local = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}T10:00`;
      await p.getByLabel("Starts").fill(local);
      await p.getByLabel("Place (optional)").fill("Synthetic hall");
    }
    await p.getByRole("button", { name: "Save draft" }).click();
    await p.waitForURL((u) => recordPath.test(u.pathname));
    const id = new URL(p.url()).pathname.match(recordPath)?.[1];
    if (!id) throw new Error(`no id captured for ${k.kind}`);
    created.push(id);
    await p.getByRole("button", { name: "Publish" }).click();
    await expect(p.getByRole("status").filter({ hasText: PUBLISHED })).toBeVisible();
  });
}

test.describe("Phase 8D G2 public detail pages", () => {
  test.beforeAll(async ({ browser }, info) => {
    if (info.project.name !== "desktop-chrome") return;
    await signIn(browser);
  });

  test.afterAll(async ({}, info) => {
    if (info.project.name !== "desktop-chrome" || created.length === 0) return;
    const client = await connectVerified(e2eEnv());
    try {
      await client.query("BEGIN");
      const me = (await client.query<{ id: string }>(`SELECT id FROM "user" WHERE username = $1`, [creds().admin])).rows[0]?.id;
      if (!me) throw new Error("e2e account not found; nothing deleted");
      const n = (await client.query(`DELETE FROM cms_post WHERE id = ANY($1) AND created_by_id = $2 AND title = ANY($3)`, [created, me, KINDS.map((k) => k.title)])).rowCount ?? 0;
      if (n !== created.length) throw new Error(`cleanup stopped (rolled back): cms_post ${n} of ${created.length}`);
      await client.query("COMMIT");
      console.log(`[e2e public-details] removed by exact id: cms_post ${n}`);
    } catch (e) {
      await client.query("ROLLBACK").catch(() => undefined);
      console.error("[e2e public-details] cleanup not done:", e instanceof Error ? e.message : "unknown");
      throw e; // KI-140: rows left on Test must fail the run, not just print a line
    } finally {
      await client.end();
    }
  });

  for (const k of KINDS) {
    test(`${k.kind.toLowerCase()} detail page: 360 / 768 / 1280 px, axe, one h1, no overflow`, async ({ browser }, info) => {
      test.skip(info.project.name !== "desktop-chrome", "sets its own widths");
      await publish(browser, k);
      const path = await withPage(browser, anonCtx(360), async (a) => {
        expect((await a.goto(k.listing))?.status()).toBe(200);
        if (k.kind === "EVENT") {
          // By design a future event is listed twice: once under "Upcoming", once under "All events" (post-views).
          for (const region of ["Upcoming", "All events"]) await expect(a.getByRole("region", { name: region, exact: true }).getByRole("link", { name: k.title })).toHaveCount(1);
          await a.getByRole("region", { name: "Upcoming", exact: true }).getByRole("link", { name: k.title }).click();
        } else {
          await a.getByRole("link", { name: k.title }).click();
        }
        await a.waitForURL((u) => u.pathname.startsWith(`${k.listing}/`));
        return new URL(a.url()).pathname;
      });
      for (const w of WIDTHS) {
        await withPage(browser, anonCtx(w), async (a) => {
          expect((await a.goto(path))?.status(), `${path} ${w}`).toBe(200);
          await expect(a.getByRole("heading", { level: 1, name: k.title })).toBeVisible();
          await expect(a.getByRole("heading", { level: 2, name: "Synthetic heading" })).toBeVisible();
          await expect(a.getByRole("listitem").filter({ hasText: "second item" })).toBeVisible();
          await expect(a.getByRole("banner").getByRole("link", { name: "Parent & student login", exact: true })).toBeVisible();
          if (k.kind === "EVENT") await expect(a.getByText("Synthetic hall")).toBeVisible();
          await checkPage(a, `${k.kind} ${w}`);
        });
      }
    });
  }

  test("/assistant renders at 360 / 768 / 1280 px (on or off)", async ({ browser }, info) => {
    test.skip(info.project.name !== "desktop-chrome", "sets its own widths");
    for (const w of WIDTHS) {
      await withPage(browser, anonCtx(w), async (a) => {
        expect((await a.goto("/assistant"))?.status(), `/assistant ${w}`).toBe(200);
        await checkPage(a, `/assistant ${w}`);
      });
    }
  });
});
