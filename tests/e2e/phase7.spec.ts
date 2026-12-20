import { readFileSync, statSync } from "node:fs";
import { expect, test, type Browser, type BrowserContextOptions, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { E2E_CLIENT_IPS } from "./e2e-clients";
import { connectVerified, e2eEnv } from "./global-setup";
import { applyPhase7Settings, restorePhase7Settings, type Phase7Fixture } from "./phase7-fixture";

/**
 * Phase 7 closure — the 7B–7F journeys (PHASE_7_PLAN §13.2) on the Test branch, each acted at 360 px and its result
 * checked at 360 / 768 / 1280 px with axe (serious / critical) and no horizontal overflow:
 *   1. library: issue → (loan moved 3 days past due) → return → late fine, posted to fees;
 *   2. certificates: prepare → issue → download a Bonafide (PDF);
 *   3. TC: prepared by one person, the clearance warning acknowledged and issued by another;
 *   4. inventory: receive then issue stock;
 *   5. asset disposal: proposed by one person, approved by another;
 *   6. school document upload → listed on the expiry page (the inbox alert comes from the daily cron step, which also
 *      runs the system clean-up: it is called only with E2E_RUN_DAILY_ALERTS=1, owner approval needed on Test);
 *   7. student import: window opened by one Super Admin, file checked and imported by another, window closed.
 * Fixture: phase7-fixture.ts (global-setup). The school's current session, library rules and certificate formats are
 * switched in beforeAll and put back in afterAll (global-teardown also restores them after an interrupted run).
 * Runs once (desktop-chrome project): it sets its own viewport widths.
 */
test.skip(!process.env.E2E_DATABASE_URL, "PENDING: needs a seeded development/test database (E2E_DATABASE_URL)");

type Creds = { admin: string; password: string; phase7: Phase7Fixture };
const creds = (): Creds => {
  const all = JSON.parse(readFileSync("playwright/.cache/e2e-credentials.json", "utf8"));
  return { admin: all["ui-audit"].admin, password: all["ui-audit"].password, phase7: all.phase7 };
};
const STATE = { admin: "playwright/.cache/phase7-admin.json", checker: "playwright/.cache/phase7-checker.json" } as const;
type Who = keyof typeof STATE;
const ctxFor = (who: Who, width: number): BrowserContextOptions => ({
  storageState: STATE[who],
  viewport: { width, height: 800 },
  isMobile: width < 1280,
  hasTouch: width < 1280,
  extraHTTPHeaders: { "x-forwarded-for": E2E_CLIENT_IPS["ui-audit"] },
});
const WIDTHS = [360, 768, 1280] as const;

async function signIn(browser: Browser, who: Who) {
  try {
    statSync(STATE[who]);
    return; // a retry reuses the session (login rate limit)
  } catch {
    /* first run */
  }
  const ctx = await browser.newContext({ extraHTTPHeaders: { "x-forwarded-for": E2E_CLIENT_IPS["ui-audit"] } });
  const page = await ctx.newPage();
  await page.goto("/login");
  await page.getByLabel("Username").fill(who === "admin" ? creds().admin : creds().phase7.checker);
  await page.getByLabel("Password", { exact: true }).fill(creds().password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL((u) => u.pathname.startsWith("/erp"));
  await ctx.storageState({ path: STATE[who] });
  await ctx.close();
}

async function checkPage(page: Page, label: string) {
  const axe = await new AxeBuilder({ page }).analyze();
  expect(axe.violations.filter((v) => v.impact === "serious" || v.impact === "critical").map((v) => v.id), `${label}: axe`).toEqual([]);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow, `${label}: horizontal overflow`).toBeLessThanOrEqual(0);
}

/** Opens `path` as `who` at every width and runs `check` + axe / overflow on it. */
async function atEveryWidth(browser: Browser, who: Who, path: string, label: string, check: (p: Page) => Promise<void>) {
  for (const width of WIDTHS) {
    const ctx = await browser.newContext(ctxFor(who, width));
    const p = await ctx.newPage();
    await p.goto(path);
    await check(p);
    await checkPage(p, `${label} ${width}`);
    await ctx.close();
  }
}

/** Acts as `who` at 360 px. */
async function at360<T>(browser: Browser, who: Who, act: (p: Page) => Promise<T>): Promise<T> {
  const ctx = await browser.newContext(ctxFor(who, 360));
  try {
    return await act(await ctx.newPage());
  } finally {
    await ctx.close();
  }
}

/** A saved certificate's own page (not /new, whose query string would also match a loose pattern). */
const isCertificatePage = (u: URL) => /^\/erp\/certificates\/[^/]+$/.test(u.pathname) && u.pathname !== "/erp/certificates/new" && u.pathname !== "/erp/certificates/numbering";
const status = (p: Page, text: string | RegExp) => p.getByRole("status").filter({ hasText: text });
/** A tiny well-formed one-page PDF (synthetic). */
function tinyPdf(): Buffer {
  const objs = ["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [3 0 R] /Count 1 >>", "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >>"];
  let body = "%PDF-1.4\n";
  const offsets: number[] = [];
  objs.forEach((o, i) => {
    offsets.push(body.length);
    body += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = body.length;
  body += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`;
  body += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(body, "latin1");
}

test.describe("Phase 7 journeys (7B–7F)", () => {
  let f: Phase7Fixture;

  test.beforeAll(async ({ browser }, info) => {
    if (info.project.name !== "desktop-chrome") return;
    f = creds().phase7;
    expect(f, "phase7 fixture (global-setup)").toBeTruthy();
    const client = await connectVerified(e2eEnv()); // same target guard as setup / teardown (Test only under test:e2e:test)
    try {
      await applyPhase7Settings(client, { sessionId: f.sessionId, tag: f.tag });
    } finally {
      await client.end();
    }
    await signIn(browser, "admin");
    await signIn(browser, "checker");
  });

  test.afterAll(async ({}, info) => {
    if (info.project.name !== "desktop-chrome") return;
    const client = await connectVerified(e2eEnv());
    try {
      await restorePhase7Settings(client);
    } finally {
      await client.end();
    }
  });

  test.beforeEach(({}, info) => {
    test.skip(info.project.name !== "desktop-chrome", "sets its own viewport widths; runs once");
    test.setTimeout(300_000);
  });

  test("7B library: issue, return 3 days late → late fine added to fees", async ({ browser }) => {
    await at360(browser, "admin", async (p) => {
      await p.goto(`/erp/library/desk?kind=STUDENT&id=${f.dina.id}`);
      await expect(p.getByRole("heading", { name: new RegExp(f.dina.name) })).toBeVisible();
      await p.getByLabel("Issue books — accession numbers").fill(f.accessionNo);
      await checkPage(p, "desk 360");
      await p.getByRole("button", { name: "Issue", exact: true }).click();
      await expect(p.getByRole("heading", { name: "On loan (1)" })).toBeVisible({ timeout: 30_000 });
      await expect(p.getByText(f.bookTitle)).toBeVisible();
    });
    // Time travel on the fixture loan only: due 3 days ago (issued 14 days before that), in the school's time zone.
    const client = await connectVerified(e2eEnv());
    try {
      const { rowCount } = await client.query(
        `UPDATE library_loan l SET due_on = (now() AT TIME ZONE coalesce(s.timezone, 'Asia/Kolkata'))::date - 3, issued_on = (now() AT TIME ZONE coalesce(s.timezone, 'Asia/Kolkata'))::date - 17, updated_at = now()
           FROM school_setting s, library_copy c WHERE s.id = 'default' AND c.id = l.copy_id AND c.accession_no = $1 AND l.returned_on IS NULL AND l.student_id = $2`,
        [f.accessionNo, f.dina.id],
      );
      expect(rowCount, "one open fixture loan").toBe(1);
    } finally {
      await client.end();
    }
    await at360(browser, "admin", async (p) => {
      await p.goto("/erp/library/desk");
      await p.getByLabel("Return a book — accession number").fill(f.accessionNo);
      await p.getByRole("button", { name: "Return", exact: true }).click();
      const done = status(p, "returned");
      await expect(done).toContainText("3 days late", { timeout: 30_000 });
      await expect(done).toContainText("late fine ₹6.00 (added to fees)");
      await checkPage(p, "desk after return 360");
    });
    await atEveryWidth(browser, "admin", "/erp/library/fines?status=CHARGED", "fines register", async (p) => {
      const row = p.getByRole("listitem").filter({ hasText: f.accessionNo });
      await expect(row).toHaveCount(1);
      await expect(row).toContainText("₹6.00");
    });
    await atEveryWidth(browser, "admin", `/erp/fees/charges?session=${f.sessionId}`, "fees charges", async (p) => {
      const row = p.getByRole("listitem").filter({ hasText: f.dina.code });
      await expect(row).toHaveCount(1);
      await expect(row).toContainText("₹6.00");
    });
  });

  test("7C certificates: prepare, issue and download a Bonafide", async ({ browser }) => {
    const id = await at360(browser, "admin", async (p) => {
      await p.goto(`/erp/certificates/new?type=BONAFIDE&q=${encodeURIComponent(f.dina.code)}`);
      await p.getByRole("link", { name: new RegExp(f.dina.name) }).click();
      await p.getByLabel("Purpose").fill("Opening a bank account");
      await checkPage(p, "prepare bonafide 360");
      await p.getByRole("button", { name: "Save draft" }).click();
      await p.waitForURL(isCertificatePage, { timeout: 30_000 });
      await expect(p.getByRole("heading", { name: /\(draft\)/ })).toBeVisible();
      await p.getByRole("button", { name: "Issue certificate" }).click();
      // The issue form goes once the certificate is issued: the permanent number appears in the heading.
      await expect(p.getByRole("heading", { name: new RegExp(`B${f.tag}/\\d{4}`) })).toBeVisible({ timeout: 30_000 });
      const pdf = await p.request.get(await p.getByRole("link", { name: "Download PDF" }).getAttribute("href").then((h) => h!));
      expect(pdf.status()).toBe(200);
      expect(pdf.headers()["content-type"]).toContain("application/pdf");
      expect((await pdf.body()).subarray(0, 5).toString()).toBe("%PDF-");
      return new URL(p.url()).pathname.split("/").pop()!;
    });
    await atEveryWidth(browser, "admin", `/erp/certificates/${id}`, "bonafide", async (p) => {
      await expect(p.getByRole("heading", { name: new RegExp(`B${f.tag}/\\d{4}`) })).toBeVisible();
      await expect(p.getByText(/downloaded 1×/)).toBeVisible();
    });
  });

  test("7C TC: prepared by one person; the clearance warning is acknowledged and the TC issued by another", async ({ browser }) => {
    const id = await at360(browser, "checker", async (p) => {
      await p.goto(`/erp/certificates/new?type=TRANSFER&q=${encodeURIComponent(f.cora.code)}`);
      await p.getByRole("link", { name: new RegExp(f.cora.name) }).click();
      await p.getByLabel("Reason for leaving").fill("Family relocation");
      await p.getByLabel("General conduct").fill("Good");
      await p.getByRole("button", { name: "Save draft" }).click();
      await p.waitForURL(isCertificatePage, { timeout: 30_000 });
      await expect(p.getByRole("button", { name: "Issue certificate" })).toHaveCount(0); // maker ≠ checker
      return new URL(p.url()).pathname.split("/").pop()!;
    });
    await at360(browser, "admin", async (p) => {
      await p.goto(`/erp/certificates/${id}`);
      await expect(p.getByText("Before issuing the TC")).toBeVisible();
      await expect(p.getByText("Transport: still allocated")).toBeVisible();
      await checkPage(p, "TC clearance 360");
      await p.getByLabel("I have seen the outstanding items above and am issuing the certificate anyway.").check();
      await p.getByRole("button", { name: "Issue certificate" }).click();
      await expect(p.getByRole("heading", { name: new RegExp(`T${f.tag}/\\d{4}`) })).toBeVisible({ timeout: 30_000 });
    });
    await atEveryWidth(browser, "admin", `/erp/certificates/${id}`, "TC", async (p) => {
      await expect(p.getByRole("heading", { name: new RegExp(`T${f.tag}/\\d{4}`) })).toBeVisible();
    });
  });

  test("7D inventory: receive 20, issue 5 → 15 on hand", async ({ browser }) => {
    await at360(browser, "admin", async (p) => {
      await p.goto(`/erp/inventory/items/${f.itemId}`);
      await p.locator("#rc-loc").selectOption({ label: f.locationName });
      await p.locator("#rc-qty").fill("20");
      await p.getByRole("button", { name: "Receive", exact: true }).click();
      await expect(status(p, "Received.")).toContainText("Now 20 here.", { timeout: 30_000 });
      await p.locator("#is-loc").selectOption({ label: `${f.locationName} (20)` });
      await p.locator("#is-qty").fill("5");
      await p.locator("#is-to").fill("E2E Science lab");
      await checkPage(p, "stock issue 360");
      await p.getByRole("button", { name: "Issue", exact: true }).click();
      await expect(status(p, "Issued.")).toContainText("15 left here.", { timeout: 30_000 });
    });
    await atEveryWidth(browser, "admin", `/erp/inventory/items/${f.itemId}`, "stock card", async (p) => {
      await expect(p.getByText("15 box on hand")).toBeVisible();
    });
  });

  test("7D asset disposal: proposed by one person, approved by another", async ({ browser }) => {
    await at360(browser, "checker", async (p) => {
      await p.goto(`/erp/inventory/assets/${f.assetId}`);
      await p.locator("summary", { hasText: "Propose disposal" }).click();
      await p.locator("#dp-method").selectOption("SCRAPPED");
      await p.locator("#dp-reason").fill("Broken beyond repair");
      await p.getByRole("button", { name: "Propose", exact: true }).click();
      await expect(p.getByText("Awaiting decision")).toBeVisible({ timeout: 30_000 });
    });
    await at360(browser, "admin", async (p) => {
      await p.goto("/erp/inventory/disposals");
      const row = p.getByRole("listitem").filter({ hasText: f.assetTag });
      await expect(row).toHaveCount(1);
      await row.getByLabel("Decision").selectOption("APPROVE");
      await checkPage(p, "disposals 360");
      await row.getByRole("button", { name: "Decide" }).click();
      await expect(row).toHaveCount(0, { timeout: 30_000 }); // decided → off the list
    });
    await atEveryWidth(browser, "admin", `/erp/inventory/assets/${f.assetId}`, "disposed asset", async (p) => {
      await expect(p.getByText("Approved", { exact: true })).toBeVisible();
    });
  });

  test("7E school document: upload at 360 → listed on the expiry page", async ({ browser }) => {
    const title = `E2E P7 Doc ${f.tag}`;
    const expires = new Date(Date.now() + 10 * 86_400_000).toISOString().slice(0, 10);
    await at360(browser, "admin", async (p) => {
      await p.goto("/erp/school-documents");
      const upload = p.getByRole("region", { name: "Upload a document" }); // the list filter above has its own "Category"
      await upload.getByLabel("Category").selectOption("SAFETY");
      await upload.getByLabel("Title").fill(title);
      await upload.getByLabel("Expires on (leave empty if it doesn't)").fill(expires);
      await upload.getByLabel("File").setInputFiles({ name: "e2e-noc.pdf", mimeType: "application/pdf", buffer: tinyPdf() });
      await checkPage(p, "school documents 360");
      await upload.getByRole("button", { name: "Upload document" }).click();
      await p.waitForURL(/\/erp\/school-documents\/[^/?]+\?upload=ok/, { timeout: 30_000 });
      await expect(p.getByRole("heading", { name: title })).toBeVisible();
    });
    await atEveryWidth(browser, "admin", "/erp/school-documents/expiring", "expiring documents", async (p) => {
      await expect(p.getByText(title)).toBeVisible();
    });
    if (process.env.E2E_RUN_DAILY_ALERTS !== "1") {
      test.info().annotations.push({ type: "pending", description: "Inbox alert not checked: the daily cron step also runs the system clean-up on Test (needs E2E_RUN_DAILY_ALERTS=1, owner approval)." });
      return;
    }
    const cron = await (await browser.newContext()).request.post("/api/cron/cleanup", { headers: { authorization: `Bearer ${e2eEnv().CRON_SECRET ?? ""}` } });
    expect(cron.status()).toBe(200);
    const body = (await cron.json()) as { alerts: { schooldocs: { created: number; alreadySent: boolean } | "failed" } };
    expect(body.alerts.schooldocs).not.toBe("failed");
    await atEveryWidth(browser, "admin", "/erp/inbox", "inbox", async (p) => {
      await expect(p.getByText(/school documents? (is|are) expired or expiring within 30 days/).first()).toBeVisible();
    });
  });

  test("7F student import: window opened by one Super Admin, file checked and imported by another", async ({ browser }) => {
    await at360(browser, "checker", async (p) => {
      await p.goto("/erp/students/import");
      await p.locator("#window-reason").fill("E2E synthetic go-live check of the import screen");
      await p.getByRole("button", { name: "Open for 30 minutes" }).click();
      await expect(p.getByText(/Open until .*opened by you/)).toBeVisible({ timeout: 30_000 });
    });
    const header = ["Admission No", "First Name", "Middle Name", "Last Name", "Date of Birth", "Gender", "Class", "Section", "Admission Date", "Student Phone", "Student Email", "Guardian Relation", "Guardian Name", "Guardian Phone", "Guardian Email", "Guardian Occupation", "Second Guardian Relation", "Second Guardian Name", "Second Guardian Phone"];
    const row = (n: number, first: string) => [`E2EIMP-${f.tag}-${n}`, first, "", "Synthimport", "2016-05-0" + n, "Female", f.classCode, "A", "2024-06-01", "", "", "Mother", "Synthetic Parent", `970000${String(1000 + n)}`, "", "", "", "", ""];
    const csv = [header, row(1, "Ira"), row(2, "Uma")].map((r) => r.join(",")).join("\r\n") + "\r\n";
    await at360(browser, "admin", async (p) => {
      await p.goto("/erp/students/import");
      await p.locator("#imp-session").selectOption(f.sessionId);
      await p.locator("#imp-file").setInputFiles({ name: "students.csv", mimeType: "text/csv", buffer: Buffer.from(csv, "utf8") });
      await p.getByRole("button", { name: "Check file" }).click();
      const results = p.getByRole("region", { name: "Check results" });
      await expect(results).toContainText("2 row(s) → 2 new student(s)", { timeout: 60_000 });
      await checkPage(p, "import check 360");
      await p.getByRole("button", { name: "Import 2 students" }).click();
      await expect(status(p, "Imported 2 students.")).toBeVisible({ timeout: 60_000 });
    });
    await atEveryWidth(browser, "admin", `/erp/students?session=${f.sessionId}&q=${encodeURIComponent(`E2EIMP-${f.tag}`)}`, "imported students", async (p) => {
      // Table on wide screens, cards on narrow ones: the name is in both, one of them hidden.
      await expect(p.getByText("Ira Synthimport").locator("visible=true").first()).toBeVisible();
      await expect(p.getByText("Uma Synthimport").locator("visible=true").first()).toBeVisible();
    });
    await at360(browser, "checker", async (p) => {
      await p.goto("/erp/students/import");
      await p.getByRole("button", { name: "Close the window now" }).click();
      await expect(p.getByText(/^Closed\./)).toBeVisible({ timeout: 30_000 });
    });
  });
});
