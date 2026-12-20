import { expect, test, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

/**
 * Phase 8A-M1 — public /verify (ADR-052). Unauthenticated. The valid / revoked / certificate-facts answers are proven
 * against the Test database in tests/integration/public-verify.test.ts; this journey covers the page itself: form,
 * offline rejection of malformed input, the fragment hand-off (code removed from the address bar, POSTed, never in a
 * query string), accessibility and the 360 px layout.
 */
const LEAKS = /prisma|ECONNREFUSED|postgres(ql)?:\/\/|stack trace|at \w+ \(/i;
const UNKNOWN = "0000-0000-0000-0000"; // well-formed; matches no document (80-bit space)

async function a11y(page: Page) {
  const results = await new AxeBuilder({ page }).analyze();
  const serious = results.violations.filter((v) => v.impact === "serious" || v.impact === "critical");
  expect(serious.map((v) => `${v.id}: ${v.help} (${v.nodes.length})`)).toEqual([]);
}

test("verify page: labelled form, accessible, no horizontal scroll, 44 px targets on phones", async ({ page }) => {
  await page.goto("/verify");
  await expect(page.getByRole("heading", { level: 1, name: "Verify a document" })).toBeVisible();
  await expect(page.getByLabel("Verification code")).toBeVisible();
  await a11y(page);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  if ((page.viewportSize()?.width ?? 1280) < 640) {
    for (const el of [page.getByLabel("Verification code"), page.getByRole("button", { name: "Check" })]) expect((await el.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  }
});

test("empty and malformed codes are refused with guidance and no internals", async ({ page }) => {
  await page.goto("/verify");
  await page.getByRole("button", { name: "Check" }).click();
  await expect(page.getByText("Enter the code printed on the document.")).toBeVisible();
  await page.getByLabel("Verification code").fill("hello world");
  await page.getByRole("button", { name: "Check" }).click();
  await expect(page.getByRole("status")).toContainText("That is not a verification code");
  expect(await page.content()).not.toMatch(LEAKS);
});

test.describe("with a database", () => {
  test.skip(!process.env.E2E_DATABASE_URL, "PENDING: needs the Test database (E2E_DATABASE_URL)");

  test("an unknown code: 'No document found', POSTed (never a query string)", async ({ page }) => {
    const gets: string[] = [];
    page.on("request", (r) => {
      if (r.method() === "GET") gets.push(r.url());
    });
    await page.goto("/verify");
    await page.getByLabel("Verification code").fill(UNKNOWN);
    await page.getByRole("button", { name: "Check" }).click();
    await expect(page.getByRole("status")).toContainText("No document found");
    expect(gets.filter((u) => u.includes("0000-0000") || u.includes("0000000000000000"))).toEqual([]);
    await a11y(page);
  });

  test("a code in the URL fragment is checked, then removed from the address bar", async ({ page }) => {
    await page.goto(`/verify#${UNKNOWN}`);
    await expect(page.getByRole("status")).toContainText("No document found");
    expect(new URL(page.url()).hash).toBe("");
    await expect(page.getByLabel("Verification code")).toHaveValue(UNKNOWN);
    expect(await page.content()).not.toMatch(LEAKS);
  });
});
