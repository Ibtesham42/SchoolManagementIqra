import { readFileSync, statSync, writeFileSync } from "node:fs";
import ExcelJS from "exceljs";
import { expect, test, type Browser, type BrowserContextOptions } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { E2E_CLIENT_IPS } from "./e2e-clients";
import { connectVerified, e2eEnv } from "./global-setup";

/**
 * KI-119 (exceljs / unzipper override): a real XLSX round trip through the ERP in the built server — download the marks
 * import template (XLSX written by exceljs on the server), fill in a mark, upload it (parsed by exceljs on the server),
 * check the preview, confirm, and read the saved mark back. Uses the ui-audit family's synthetic exam (portal-fixture
 * enrollFixtureChild: exam open for marks entry, theory out of 100, the audit child enrolled in the fixture section).
 * The saved marks sheet and mark are removed by global-teardown (they hang off this run's fixture exam subject). Runs once (desktop-chrome project).
 */
test.skip(!process.env.E2E_DATABASE_URL, "PENDING: needs a seeded development/test database (E2E_DATABASE_URL)");

type Creds = { admin: string; password: string; portal: { ownStudentId: string } };
const creds = (): Creds => JSON.parse(readFileSync("playwright/.cache/e2e-credentials.json", "utf8"))["ui-audit"];
const STATE = "playwright/.cache/marks-admin.json";
const ctxFor = (width: number): BrowserContextOptions => ({
  storageState: STATE,
  viewport: { width, height: 800 },
  isMobile: width < 1280,
  hasTouch: width < 1280,
  acceptDownloads: true,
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

/** Read only (same target guard as setup / teardown; Test only under test:e2e:test). */
async function readOnly<T extends Record<string, unknown>>(sql: string, params: unknown[]): Promise<T[]> {
  const client = await connectVerified(e2eEnv());
  try {
    await client.query("BEGIN READ ONLY");
    const { rows } = await client.query<T>(sql, params);
    await client.query("ROLLBACK");
    return rows;
  } finally {
    await client.end();
  }
}

test.describe("XLSX round trip through the marks import (KI-119)", () => {
  let f: { examSubjectId: string; sectionId: string; studentCode: string; fullName: string; enrollmentId: string };

  test.beforeAll(async ({ browser }, info) => {
    if (info.project.name !== "desktop-chrome") return;
    const rows = await readOnly<{ es: string; section: string; student_code: string; full_name: string; enrollment_id: string }>(
      `SELECT es.id AS es, se.section_id AS section, s.student_code, s.full_name, se.id AS enrollment_id
         FROM student s JOIN student_enrollment se ON se.student_id = s.id
         JOIN section x ON x.id = se.section_id
         JOIN class_subject cs ON cs.class_id = x.class_id AND cs.academic_session_id = se.academic_session_id
         JOIN exam_subject es ON es.class_subject_id = cs.id
         JOIN examination e ON e.id = es.examination_id AND e.name LIKE 'E2E Audit Exam %'
        WHERE s.id = $1`,
      [creds().portal.ownStudentId],
    );
    expect(rows, "marks fixture").toHaveLength(1);
    const r = rows[0]!;
    f = { examSubjectId: r.es, sectionId: r.section, studentCode: r.student_code, fullName: r.full_name, enrollmentId: r.enrollment_id };
    await signIn(browser);
  });

  test("download the XLSX template at 360 px, fill in a mark, upload, preview, confirm; the mark is saved", async ({ browser }, info) => {
    test.skip(info.project.name !== "desktop-chrome", "sets its own viewport widths; runs once");
    test.setTimeout(180_000);
    const sheetUrl = `/erp/academic/marks/sheet?es=${encodeURIComponent(f.examSubjectId)}&section=${encodeURIComponent(f.sectionId)}`;
    const mobile = await browser.newContext(ctxFor(360));
    const page = await mobile.newPage();
    await page.goto(sheetUrl);
    await page.locator("summary", { hasText: "Import marks from a spreadsheet" }).click();

    // 1. Download: the server writes the XLSX with exceljs.
    const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Template (XLSX)" }).click()]);
    expect(download.suggestedFilename()).toMatch(/\.xlsx$/);
    const template = readFileSync(await download.path());
    expect(template.subarray(0, 2).toString("latin1"), "an XLSX (zip) file").toBe("PK");
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(template as unknown as ArrayBuffer);
    const ws = wb.worksheets[0]!;
    const header = (ws.getRow(1).values as unknown[]).slice(1).map(String);
    expect(header.slice(0, 4)).toEqual(["Student ID", "Roll No", "Name", "Theory"]);
    let row = 0;
    ws.eachRow((r, n) => {
      if (String(r.getCell(1).value) === f.studentCode) row = n;
    });
    expect(row, "the fixture child is in the template").toBeGreaterThan(1);
    expect(String(ws.getRow(row).getCell(3).value)).toBe(f.fullName);

    // 2. Fill in a mark and upload: the server parses the XLSX with exceljs.
    ws.getRow(row).getCell(4).value = 42;
    const filled = info.outputPath("marks-filled.xlsx");
    writeFileSync(filled, Buffer.from(await wb.xlsx.writeBuffer()));
    await page.locator("#marks-file").setInputFiles(filled);
    await page.getByRole("button", { name: "Check file" }).click();
    const preview = page.getByRole("region", { name: "Import preview" });
    await expect(preview).toContainText("1 new", { timeout: 30_000 });
    await expect(preview).toContainText(f.fullName);
    await expect(preview).toContainText("42");

    // 3. Confirm.
    await page.getByRole("button", { name: "Import 1 student" }).click();
    await expect(page.getByText("Imported: 1 new, 0 changed.")).toBeVisible({ timeout: 30_000 });
    const axe = await new AxeBuilder({ page }).analyze();
    expect(axe.violations.filter((v) => v.impact === "serious" || v.impact === "critical").map((v) => v.id), "axe after import").toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), "no horizontal overflow at 360").toBeLessThanOrEqual(0);
    await mobile.close();

    // 4. The mark is stored (read only) and shown on the sheet at 1280 px.
    const saved = await readOnly<{ status: string; theory: string | null }>(`SELECT status::text AS status, theory::text AS theory FROM examination_marks WHERE enrollment_id = $1`, [f.enrollmentId]);
    expect(saved).toEqual([{ status: "PRESENT", theory: expect.stringMatching(/^42(\.0+)?$/) }]);
    const desktop = await browser.newContext(ctxFor(1280));
    const p2 = await desktop.newPage();
    await p2.goto(sheetUrl);
    await expect(p2.locator('input[value="42"]').first()).toBeVisible();
    await desktop.close();
  });
});
