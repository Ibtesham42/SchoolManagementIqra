import { expect, test, type Browser, type Page } from "@playwright/test";
import { E2E_CLIENT_IPS } from "./e2e-clients";

/**
 * Phase 8D-G3 — keyboard use and focus on the public website (PHASE_8D_PLAN §2). Anonymous visitor, read-only: nothing
 * is submitted and no account is used, so this spec writes nothing to the database.
 *   1. the first Tab reaches a VISIBLE "Skip to content" link, and Enter moves to <main id="main">;
 *   2. every element Tab reaches on the home and admissions pages shows a visible focus indicator and is on screen;
 *   3. no keyboard trap: tabbing forward comes back round to the skip link;
 *   4. at 360 px the Menu opens and closes from the keyboard and its links are reachable;
 *   5. every enquiry form control is reachable by Tab and has an accessible name;
 *   6. with prefers-reduced-motion, nothing on the page keeps animating.
 * Runs once (desktop-chrome project): it sets its own viewports.
 */
test.skip(!process.env.E2E_DATABASE_URL, "PENDING: needs a seeded development/test database (E2E_DATABASE_URL)");

const headers = { "x-forwarded-for": E2E_CLIENT_IPS["ui-audit"] };

async function open(browser: Browser, path: string, width: number, extra: Parameters<Browser["newContext"]>[0] = {}) {
  const ctx = await browser.newContext({ viewport: { width, height: 800 }, isMobile: width < 1280, hasTouch: width < 1280, extraHTTPHeaders: headers, ...extra });
  const page = await ctx.newPage();
  const res = await page.goto(path);
  expect(res?.status(), path).toBe(200);
  return { ctx, page };
}

/** What the focused element looks like: a short label, whether a focus indicator is drawn, and whether it is on screen. */
function focusInfo(page: Page) {
  return page.evaluate(() => {
    const el = document.activeElement as HTMLElement | null;
    if (!el || el === document.body) return null;
    const cs = getComputedStyle(el);
    const outline = cs.outlineStyle !== "none" && parseFloat(cs.outlineWidth) > 0;
    const ring = cs.boxShadow !== "none" && cs.boxShadow !== "";
    const r = el.getBoundingClientRect();
    const label = `${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ""} "${(el.getAttribute("aria-label") ?? el.textContent ?? "").trim().slice(0, 40)}"`;
    return { label, indicator: outline || ring, visible: r.width > 0 && r.height > 0, skip: el.textContent?.trim() === "Skip to content" };
  });
}

test.describe("Phase 8D-G3 public keyboard and focus", () => {
  test.beforeEach(({}, info) => {
    test.skip(info.project.name !== "desktop-chrome", "runs once, on desktop-chrome (sets its own viewports)");
  });

  for (const width of [360, 1280]) {
    test(`skip link is the first stop and moves to main (${width} px)`, async ({ browser }) => {
      const { ctx, page } = await open(browser, "/", width);
      try {
        await page.keyboard.press("Tab");
        const f = await focusInfo(page);
        expect(f?.skip, "first Tab stop is the skip link").toBe(true);
        expect(f?.visible, "skip link is visible when focused").toBe(true);
        await page.keyboard.press("Enter");
        await expect(page).toHaveURL(/#main$/);
        await expect(page.locator("main#main")).toBeInViewport();
      } finally {
        await ctx.close();
      }
    });
  }

  for (const path of ["/", "/admissions"]) {
    test(`${path}: every Tab stop shows focus, and tabbing comes back round (no trap)`, async ({ browser }) => {
      const { ctx, page } = await open(browser, path, 1280);
      try {
        const problems: string[] = [];
        const seen = new Set<string>();
        let wrapped = false;
        for (let i = 0; i < 250; i++) {
          await page.keyboard.press("Tab");
          const f = await focusInfo(page);
          if (!f) continue; // the document itself between the last control and the first
          if (f.skip && i > 0) {
            wrapped = true;
            break;
          }
          seen.add(f.label);
          if (!f.visible) problems.push(`${f.label}: focused but not on screen`);
          else if (!f.indicator) problems.push(`${f.label}: no visible focus indicator`);
        }
        expect(seen.size, "page has keyboard-reachable controls").toBeGreaterThan(3);
        expect(wrapped, "tabbing forward returns to the skip link (no keyboard trap)").toBe(true);
        expect(problems).toEqual([]);
      } finally {
        await ctx.close();
      }
    });
  }

  test("360 px: the Menu opens and closes from the keyboard and its links are reachable", async ({ browser }) => {
    const { ctx, page } = await open(browser, "/", 360);
    try {
      const summary = page.locator("header details[data-menu='phone'] > summary");
      test.skip((await summary.count()) === 0, "no menu items are published on Test");
      await summary.focus();
      await page.keyboard.press("Enter");
      const nav = page.locator("header details nav[aria-label='Main']");
      await expect(nav).toBeVisible();
      await page.keyboard.press("Tab");
      const inNav = await page.evaluate(() => !!document.activeElement?.closest("details nav"));
      expect(inNav, "Tab after opening the menu moves into it").toBe(true);
      await summary.focus();
      await page.keyboard.press("Enter");
      await expect(nav).toBeHidden();
    } finally {
      await ctx.close();
    }
  });

  test("enquiry form: every control is reachable by Tab and has an accessible name", async ({ browser }) => {
    const { ctx, page } = await open(browser, "/admissions", 1280);
    try {
      const form = page.locator("section[aria-labelledby='enquiry'] form");
      await expect(form).toHaveCount(1);
      const controls = form.locator("input:not([type=hidden]), select, textarea, button");
      const n = await controls.count();
      expect(n).toBeGreaterThan(2);
      const unnamed: string[] = [];
      const unreachable: string[] = [];
      for (let i = 0; i < n; i++) {
        const c = controls.nth(i);
        const info = await c.evaluate((el) => {
          const e = el as HTMLInputElement;
          return { name: e.name || e.type || e.tagName, tabIndex: e.tabIndex, disabled: e.disabled, honeypot: !!e.closest("[aria-hidden='true']") };
        });
        if (info.honeypot) continue; // the anti-spam field is hidden from everyone on purpose
        const accessibleName = (await c.getAttribute("aria-label")) ?? (await c.evaluate((el) => (el as HTMLInputElement).labels?.[0]?.textContent?.trim() ?? el.textContent?.trim() ?? ""));
        if (!accessibleName) unnamed.push(info.name);
        if (info.tabIndex < 0 || info.disabled) unreachable.push(info.name);
      }
      expect(unnamed, "controls without an accessible name").toEqual([]);
      expect(unreachable, "controls not reachable by Tab").toEqual([]);
    } finally {
      await ctx.close();
    }
  });

  test("prefers-reduced-motion: nothing keeps animating", async ({ browser }) => {
    const { ctx, page } = await open(browser, "/", 1280, { reducedMotion: "reduce" });
    try {
      await page.waitForLoadState("networkidle");
      const running = await page.evaluate(() => document.getAnimations().filter((a) => a.playState === "running" && (a.effect?.getTiming().iterations ?? 1) === Infinity).length);
      expect(running, "infinite animations running with reduced motion").toBe(0);
    } finally {
      await ctx.close();
    }
  });
});
