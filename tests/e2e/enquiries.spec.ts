import { readFileSync, statSync } from "node:fs";
import { expect, test, type Browser, type BrowserContextOptions, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { E2E_CLIENT_IPS } from "./e2e-clients";
import { connectVerified, e2eEnv } from "./global-setup";

/**
 * Phase 8C-M3 — the admission enquiry journey on the Test branch:
 *   1. a visitor (no account) opens /admissions at 360 / 768 / 1280 (axe, overflow), sends the form empty (field
 *      messages, nothing stored); fills it and sends at once → "please wait" with the input kept (KI-127 option C,
 *      nothing stored), sends again after the minimum fill time and gets the thank-you;
 *   2. this run's admin (Super Admin) sees the inbox alert, finds the enquiry in /erp/enquiries, opens it (contact
 *      details), marks it contacted (takes it), saves a follow-up note, closes it and reopens it — each result shown;
 *      list and detail checked at 360 / 768 / 1280 with axe;
 *   3. a visitor without a session is sent to sign-in from /erp/enquiries.
 * Database: the enquiry is written by the public form (no account owns it). Cleanup (owner rule after KI-125): ONLY the
 * enquiry this run sent — exact id captured from the ERP URL, ownership proven by its run-unique guardian name — and
 * the inbox alerts of exactly that enquiry (`enquiry:<id>`), in one transaction rolled back on any count difference.
 * audit_log is never touched. Accounts, sessions and their alerts go with the shared run teardown.
 * Runs once (desktop-chrome project): it sets its own viewport widths. PENDING owner approval to run on Test.
 */
test.skip(!process.env.E2E_DATABASE_URL, "PENDING: needs a seeded development/test database (E2E_DATABASE_URL)");

const creds = () => JSON.parse(readFileSync("playwright/.cache/e2e-credentials.json", "utf8"))["ui-audit"] as { admin: string; password: string };
const STATE = "playwright/.cache/enquiries-admin.json";
const WIDTHS = [360, 768, 1280] as const;
const IP = E2E_CLIENT_IPS["ui-audit"];
const RUN = `e2eenq${Date.now().toString(36)}`;
const GUARDIAN = `${RUN} Guardian`;
const CHILD = `${RUN} Child`;
/** Server rule MIN_FILL_MS (4 s; mirrored here, the spec doesn't import app code) plus a margin. */
const MIN_FILL_MS = 4_000;
const FILL_WAIT_MS = MIN_FILL_MS + 800;
const captured: { id: string | null } = { id: null };

const anon = (width: number): BrowserContextOptions => ({ viewport: { width, height: 800 }, isMobile: width < 1280, hasTouch: width < 1280, extraHTTPHeaders: { "x-forwarded-for": IP } });
const staff = (width: number): BrowserContextOptions => ({ ...anon(width), storageState: STATE });

async function checkPage(page: Page, label: string) {
  const axe = await new AxeBuilder({ page }).analyze();
  expect(axe.violations.filter((v) => v.impact === "serious" || v.impact === "critical").map((v) => v.id), `${label}: axe`).toEqual([]);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow, `${label}: horizontal overflow`).toBeLessThanOrEqual(0);
}

async function withContext<T>(browser: Browser, opts: BrowserContextOptions, act: (p: Page) => Promise<T>): Promise<T> {
  const ctx = await browser.newContext(opts);
  try {
    return await act(await ctx.newPage());
  } finally {
    await ctx.close();
  }
}

async function signIn(browser: Browser) {
  try {
    statSync(STATE);
    return;
  } catch {
    /* first use */
  }
  await withContext(browser, { extraHTTPHeaders: { "x-forwarded-for": IP } }, async (page) => {
    await page.goto("/login");
    await page.getByLabel("Username").fill(creds().admin);
    await page.getByLabel("Password", { exact: true }).fill(creds().password);
    await page.getByRole("button", { name: "Sign in" }).click();
    await page.waitForURL((u) => u.pathname.startsWith("/erp"));
    await page.context().storageState({ path: STATE });
  });
}

const status = (p: Page, text: string) => p.getByRole("status").filter({ hasText: text });

test.describe.serial("Phase 8C-M3 admission enquiries", () => {
  test.beforeAll(async ({ browser }, info) => {
    if (info.project.name === "desktop-chrome") await signIn(browser);
  });

  test.afterAll(async ({}, info) => {
    if (info.project.name !== "desktop-chrome") return;
    const client = await connectVerified(e2eEnv());
    try {
      await client.query("BEGIN");
      // The enquiry this run sent: the captured id; if the journey stopped before capturing it, the one row whose guardian
      // name is this run's unique marker (exact equality, never LIKE). Ownership = exact marker + this run's time window.
      const rows = (
        await client.query<{ id: string }>(
          captured.id
            ? `SELECT id FROM admission_enquiry WHERE id = $1 AND guardian_name = $2`
            : `SELECT id FROM admission_enquiry WHERE guardian_name = $2 AND created_at > now() - interval '2 hours' AND ($1::text IS NULL)`,
          [captured.id, GUARDIAN],
        )
      ).rows;
      if (captured.id && rows.length !== 1) throw new Error("the captured enquiry is not this run's; nothing deleted");
      if (rows.length > 1) throw new Error(`${rows.length} enquiries carry this run's marker; nothing deleted`);
      if (rows.length === 0) {
        await client.query("ROLLBACK");
        console.log("[e2e enquiries] no enquiry of this run to remove");
        return;
      }
      const id = rows[0]!.id;
      const key = `enquiry:${id}`;
      const alerts = (await client.query(`SELECT 1 FROM notification WHERE dedupe_key = $1`, [key])).rowCount ?? 0;
      const step = async (table: string, sql: string, params: unknown[], expected: number) => {
        const n = (await client.query(sql, params)).rowCount ?? 0;
        if (n !== expected) throw new Error(`cleanup stopped (rolled back): ${table} ${n} of ${expected}`);
      };
      await step("notification", `DELETE FROM notification WHERE dedupe_key = $1`, [key], alerts);
      await step("admission_enquiry", `DELETE FROM admission_enquiry WHERE id = $1 AND guardian_name = $2`, [id, GUARDIAN], 1);
      await client.query("COMMIT");
      console.log(`[e2e enquiries] removed by exact id: ${JSON.stringify({ admission_enquiry: 1, notification: alerts })}`);
    } catch (e) {
      await client.query("ROLLBACK").catch(() => undefined);
      console.error("[e2e enquiries] cleanup not done:", e instanceof Error ? e.message : "unknown");
      throw e; // KI-140: rows left on Test must fail the run, not just print a line
    } finally {
      await client.end();
    }
  });

  test("visitor: the form renders at 360 / 768 / 1280; empty → field messages; filled → thank you", async ({ browser }, info) => {
    test.skip(info.project.name !== "desktop-chrome", "sets its own widths");
    for (const w of WIDTHS) {
      await withContext(browser, anon(w), async (p) => {
        expect((await p.goto("/admissions"))?.status()).toBe(200);
        await expect(p.getByRole("heading", { level: 2, name: "Admission enquiry" })).toBeVisible();
        await expect(p.getByRole("button", { name: "Send enquiry" })).toBeVisible();
        // The honeypot is not reachable by people or assistive technology.
        await expect(p.getByRole("textbox", { name: "Leave this field empty" })).toHaveCount(0);
        await checkPage(p, `/admissions ${w}`);
      });
    }
    // Empty send after the minimum fill time → field messages, nothing stored.
    await withContext(browser, anon(768), async (p) => {
      await p.goto("/admissions");
      await p.waitForTimeout(FILL_WAIT_MS);
      await p.getByRole("button", { name: "Send enquiry" }).click();
      await expect(p.getByRole("alert").filter({ hasText: "Please correct the highlighted fields." })).toBeVisible();
      await expect(p.getByText("Enter the parent or guardian's name.")).toBeVisible();
      await expect(p.getByText("Enter a phone number.")).toBeVisible();
    });
    // KI-127 (option C): filled and sent at once (as with browser autofill) → "please wait", input kept, nothing
    // stored; the same form sent again after the wait → thank you (one enquiry in all).
    await withContext(browser, anon(360), async (p) => {
      await p.goto("/admissions");
      const shownAt = Date.now();
      await p.getByLabel("Parent or guardian's name").fill(GUARDIAN);
      await p.getByLabel("Phone number").fill("+91 90000 00000");
      await p.getByLabel("Child's name").fill(CHILD);
      await p.getByLabel("Class sought").fill("Class 1");
      await p.getByLabel("Message (optional)").fill("Synthetic e2e enquiry.");
      expect(Date.now() - shownAt, "the first send must come before the minimum fill time").toBeLessThan(MIN_FILL_MS - 1_000);
      await p.getByRole("button", { name: "Send enquiry" }).click();
      await expect(p.getByRole("alert").filter({ hasText: "Please wait a moment before submitting" })).toBeVisible();
      await expect(p.getByRole("status").filter({ hasText: "Thank you" })).toHaveCount(0);
      await expect(p.getByLabel("Parent or guardian's name")).toHaveValue(GUARDIAN);
      await expect(p.getByLabel("Child's name")).toHaveValue(CHILD);
      await checkPage(p, "please wait 360");
      const waited = Date.now() - shownAt;
      if (waited < FILL_WAIT_MS) await p.waitForTimeout(FILL_WAIT_MS - waited);
      await p.getByRole("button", { name: "Send enquiry" }).click();
      await expect(p.getByRole("status").filter({ hasText: "Thank you. Your enquiry has been sent." })).toBeVisible();
      await checkPage(p, "thank you 360");
    });
  });

  test("admin: inbox alert → enquiry → contacted → note → closed → reopened", async ({ browser }, info) => {
    test.skip(info.project.name !== "desktop-chrome", "sets its own widths");
    const url = await withContext(browser, staff(360), async (p) => {
      await p.goto("/erp/inbox");
      await expect(p.getByText("New admission enquiry").first()).toBeVisible();
      await p.goto("/erp/enquiries?status=NEW");
      const link = p.getByRole("link", { name: CHILD });
      await expect(link).toBeVisible();
      await link.click();
      await p.waitForURL((u) => /^\/erp\/enquiries\/[a-z0-9]+$/.test(u.pathname));
      captured.id = new URL(p.url()).pathname.split("/").pop()!;
      return new URL(p.url()).pathname;
    });
    await withContext(browser, staff(360), async (p) => {
      await p.goto(url);
      await expect(p.getByRole("heading", { level: 1, name: `Enquiry for ${CHILD}` })).toBeVisible();
      await expect(p.getByText(GUARDIAN)).toBeVisible();
      await expect(p.getByRole("link", { name: /\+91 90000 00000/ })).toHaveAttribute("href", "tel:+919000000000");

      await p.getByRole("button", { name: "Mark as contacted" }).click();
      await expect(status(p, "Marked as contacted.")).toBeVisible();
      await expect(p.getByText("E2E Audit Admin", { exact: false }).first()).toBeVisible(); // taken by the actor

      await p.getByLabel("Note (staff only, never shown to the family)").fill("Synthetic follow-up: called back.");
      await p.getByRole("button", { name: "Save note" }).click();
      await expect(status(p, "Follow-up note saved.")).toBeVisible();

      await p.getByRole("button", { name: "Close", exact: true }).click();
      await expect(status(p, "Closed.")).toBeVisible();
      await expect(p.getByText(/closed \d/)).toBeVisible();

      await p.getByRole("button", { name: "Mark as contacted" }).click();
      await expect(status(p, "Marked as contacted.")).toBeVisible();
      await expect(p.getByLabel("Note (staff only, never shown to the family)")).toHaveValue("Synthetic follow-up: called back.");
    });
    for (const w of WIDTHS) {
      await withContext(browser, staff(w), async (p) => {
        await p.goto("/erp/enquiries");
        await expect(p.getByRole("heading", { level: 1, name: "Admission enquiries" })).toBeVisible();
        await checkPage(p, `inbox ${w}`);
        await p.goto(url);
        await expect(p.getByRole("heading", { level: 1, name: `Enquiry for ${CHILD}` })).toBeVisible();
        await checkPage(p, `enquiry ${w}`);
      });
    }
  });

  test("no session → /erp/enquiries sends the visitor to sign in", async ({ browser }, info) => {
    test.skip(info.project.name !== "desktop-chrome", "sets its own widths");
    await withContext(browser, anon(360), async (p) => {
      await p.goto("/erp/enquiries");
      await p.waitForURL((u) => u.pathname === "/admin/login");
    });
  });
});
