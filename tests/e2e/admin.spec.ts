import { readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

/**
 * PENDING until a seeded development/test database is available (E2E_DATABASE_URL).
 * Uses the ready-to-use admin (no pending password change) and teacher created by global-setup.
 */
test.describe.configure({ mode: "serial" });
test.skip(!process.env.E2E_DATABASE_URL, "PENDING: needs a seeded development/test database (E2E_DATABASE_URL)");

type Creds = { admin: string; readyAdmin: string; teacher: string; password: string; newPassword: string };
const creds = (project: string): Creds => JSON.parse(readFileSync("playwright/.cache/e2e-credentials.json", "utf8"))[project];

async function login(page: Page, username: string, password: string) {
  await page.goto("/login");
  await page.getByLabel("Username").fill(username);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
  // Wait for the sign-in to finish: a page.goto right after the click cancelled the login POST (e2e 2026-12-06).
  await page.waitForURL((u) => u.pathname.startsWith("/erp"));
}

/**
 * Every main-menu label the user can reach: the desktop sidebar, or on phones the bottom bar plus the "More" sheet
 * (opened here — its links don't exist until it opens, so an absence check without opening proves nothing). Read in
 * that order because an open sheet hides the bar behind it from the accessibility tree. getByRole skips the
 * hidden variant of the nav (bottom bar on desktop, sidebar on phones).
 */
async function mainMenuLabels(page: Page): Promise<string[]> {
  const nav = page.getByRole("navigation", { name: "Main" });
  await expect(nav).toBeVisible();
  const labels = await nav.getByRole("link").allInnerTexts();
  const more = nav.getByRole("button", { name: "More" });
  if (await more.isVisible()) {
    await more.click();
    const sheet = page.getByRole("dialog", { name: "More" });
    await expect(sheet).toBeVisible();
    labels.push(...(await sheet.getByRole("link").allInnerTexts()));
    await page.keyboard.press("Escape");
    await expect(sheet).toHaveCount(0);
  }
  return labels.map((l) => l.trim());
}

async function a11y(page: Page) {
  const r = await new AxeBuilder({ page }).analyze();
  expect(r.violations.filter((v) => v.impact === "serious" || v.impact === "critical").map((v) => v.id)).toEqual([]);
}

test("Super Admin creates a user; the user must change the temporary password", async ({ page, browser }, info) => {
  const c = creds(info.project.name);
  await login(page, c.readyAdmin, c.password);
  await page.goto("/erp/users/new");
  const username = `e2e-new-${info.project.name}-${Date.now().toString(36)}`;
  await page.getByLabel("Full name").fill("E2E New Teacher");
  await page.getByLabel("Username").fill(username);
  await page.getByRole("checkbox", { name: /^Teacher/ }).check();
  await page.getByRole("button", { name: "Create user" }).click();
  const secret = (await page.getByTestId("one-time-secret").innerText()).trim();
  expect(secret).toMatch(/^[A-Za-z2-9]{4}-[A-Za-z2-9]{4}-[A-Za-z2-9]{4}$/);
  await a11y(page);

  const other = await browser.newPage();
  await login(other, username, secret);
  await expect(other).toHaveURL(/\/erp\/change-password$/);
  await other.close();
});

test("B5: after the forced password change the full permitted menu appears without a reload", async ({ page, browser }, info) => {
  const c = creds(info.project.name);
  await login(page, c.readyAdmin, c.password);
  await page.goto("/erp/users/new");
  const username = `e2e-b5-${info.project.name}-${Date.now().toString(36)}`;
  await page.getByLabel("Full name").fill("E2E B5 School Admin");
  await page.getByLabel("Username").fill(username);
  await page.getByRole("checkbox", { name: /^School Admin/ }).check();
  await page.getByRole("button", { name: "Create user" }).click();
  const secret = (await page.getByTestId("one-time-secret").innerText()).trim();

  const other = await browser.newPage();
  await login(other, username, secret);
  await expect(other).toHaveURL(/\/erp\/change-password$/);
  await other.getByLabel("Current password").fill(secret);
  await other.getByLabel("New password", { exact: true }).fill(c.newPassword);
  await other.getByLabel("Confirm new password").fill(c.newPassword);
  await other.getByRole("button", { name: "Update password" }).click();
  await expect(other).toHaveURL(/\/erp$/);
  // No reload: the layout must reflect the School Admin's permissions immediately. Since Phase 2 a School Admin has
  // more than 4 menu items, so on phones Settings / Users are in the "More" sheet (mainMenuLabels opens it).
  const menu = await mainMenuLabels(other);
  expect(menu).toContain("Settings");
  expect(menu).toContain("Users");
  expect(menu).not.toContain("Roles");
  await other.close();
});

test("teacher sees no admin navigation and is refused on admin pages", async ({ page }, info) => {
  const c = creds(info.project.name);
  await login(page, c.teacher, c.password);
  const menu = await mainMenuLabels(page);
  expect(menu).toContain("Dashboard"); // the menu was really read
  expect(menu).not.toContain("Users");
  expect(menu).not.toContain("Roles");
  await expect(page.getByRole("link", { name: "Users" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Roles" })).toHaveCount(0);
  for (const path of ["/erp/users", "/erp/roles", "/erp/users/new"]) {
    await page.goto(path);
    await expect(page.getByRole("heading", { name: "You don't have access to this page" })).toBeVisible();
  }
});

test("Super Admin role is shown read-only; custom role lifecycle works", async ({ page }, info) => {
  const c = creds(info.project.name);
  await login(page, c.readyAdmin, c.password);
  await page.goto("/erp/roles");
  // The role cards' accessible names start with the role name (other cards' descriptions may mention Super Admin).
  await page.getByRole("link", { name: /^Super Admin\b/ }).click();
  await expect(page.getByText("System roles cannot be modified.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Save permissions" })).toHaveCount(0);

  await page.goto("/erp/roles/new");
  const key = `E2E_${info.project.name.replace(/\W/g, "_").toUpperCase()}_${Date.now().toString(36).toUpperCase()}`;
  await page.getByLabel("Name").fill("E2E Coordinator");
  await page.getByLabel("Key").fill(key);
  await page.getByRole("button", { name: "Create role" }).click();
  await expect(page.getByRole("heading", { name: "E2E Coordinator" })).toBeVisible();
  await page.getByLabel(/View timetables/).selectOption("ALL");
  await page.getByRole("button", { name: "Save permissions" }).click();
  await expect(page.getByText(/Saved 1 permission/)).toBeVisible();
  await page.getByRole("button", { name: "Delete role" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Delete" }).click();
  await expect(page).toHaveURL(/\/erp\/roles$/);
});
