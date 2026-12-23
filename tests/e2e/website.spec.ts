import { readFileSync, statSync } from "node:fs";
import sharp from "sharp";
import { expect, test, type Browser, type BrowserContextOptions, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { E2E_CLIENT_IPS } from "./e2e-clients";
import { connectVerified, e2eEnv } from "./global-setup";

/**
 * Phase 8B-M3 — the ERP website screens on the Test branch, acted at 360 px and checked at 360 / 768 / 1280 px with axe
 * (serious / critical) and no horizontal overflow:
 *   1. screens: hub, pages, a page editor and its add-section form, posts list, menus (read-only visits);
 *   2. notice: create draft → publish → archive → delete; an anonymous visitor (8C-M2) doesn't see the draft on
 *      /notices, sees the published notice there and on its own page, and gets 404 for it once archived;
 *   3. gallery: album → photo upload (plain form post, WebP) with a description → publish → delete;
 *   4. download: PDF upload (draft) → publish → delete.
 * Note: an editor opening the Pages screen creates any missing standard page (empty, unpublished) — by design.
 * Cleanup (owner rule after KI-125): only the ids this run captured, ownership (created by this run's e2e account)
 * proven first, one transaction rolled back on any count mismatch; audit_log is never touched.
 * Runs once (desktop-chrome project): it sets its own viewport widths. PENDING owner approval to run on Test.
 */
test.skip(!process.env.E2E_DATABASE_URL, "PENDING: needs a seeded development/test database (E2E_DATABASE_URL)");

const creds = () => JSON.parse(readFileSync("playwright/.cache/e2e-credentials.json", "utf8"))["ui-audit"] as { admin: string; password: string };
const STATE = "playwright/.cache/website-admin.json";
const WIDTHS = [360, 768, 1280] as const;
const ctxFor = (width: number): BrowserContextOptions => ({ storageState: STATE, viewport: { width, height: 800 }, isMobile: width < 1280, hasTouch: width < 1280, extraHTTPHeaders: { "x-forwarded-for": E2E_CLIENT_IPS["ui-audit"] } });
const RUN = `e2eweb${Date.now().toString(36)}`;
const created = { posts: [] as string[], albums: [] as string[], downloads: [] as string[] };

async function signIn(browser: Browser) {
  try {
    statSync(STATE);
    return;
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

async function atEveryWidth(browser: Browser, path: string, label: string, check: (p: Page) => Promise<void>) {
  for (const width of WIDTHS) {
    const ctx = await browser.newContext(ctxFor(width));
    const p = await ctx.newPage();
    await p.goto(path);
    await check(p);
    await checkPage(p, `${label} ${width}`);
    await ctx.close();
  }
}

async function at360<T>(browser: Browser, act: (p: Page) => Promise<T>): Promise<T> {
  const ctx = await browser.newContext(ctxFor(360));
  try {
    return await act(await ctx.newPage());
  } finally {
    await ctx.close();
  }
}

/** 8C-M2: an anonymous visitor at 360 px (no session cookie). */
async function anonymous<T>(browser: Browser, act: (p: Page) => Promise<T>): Promise<T> {
  const ctx = await browser.newContext({ viewport: { width: 360, height: 800 }, isMobile: true, hasTouch: true, extraHTTPHeaders: { "x-forwarded-for": E2E_CLIENT_IPS["ui-audit"] } });
  try {
    return await act(await ctx.newPage());
  } finally {
    await ctx.close();
  }
}

const status = (p: Page, text: string | RegExp) => p.getByRole("status").filter({ hasText: text });
const confirm = async (p: Page, button: string, confirmLabel: string) => {
  await p.getByRole("button", { name: button, exact: true }).click();
  await p.getByRole("alertdialog").getByRole("button", { name: confirmLabel, exact: true }).click();
};
/** A record screen's path — never `/new` (the create form shares the prefix; matching it captured "new" as an id). */
const recordPath = (area: string) => new RegExp(`^/erp/website/${area}/(?!new$)([A-Za-z0-9]+)$`);
const idFrom = (url: string, area: string) => new URL(url).pathname.match(recordPath(area))?.[1];
/** Exact result banners (Playwright's hasText is a case-insensitive substring: "Published" also matched "…until it is published"). */
const PUBLISHED = /^Published\. It is on the website now\.$/;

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

test.describe("Phase 8B-M3 website screens", () => {
  test.beforeAll(async ({ browser }, info) => {
    if (info.project.name !== "desktop-chrome") return;
    await signIn(browser);
  });

  test.afterAll(async ({}, info) => {
    if (info.project.name !== "desktop-chrome") return;
    if (!created.posts.length && !created.albums.length && !created.downloads.length) return;
    const client = await connectVerified(e2eEnv());
    try {
      await client.query("BEGIN");
      const me = (await client.query<{ id: string }>(`SELECT id FROM "user" WHERE username = $1`, [creds().admin])).rows[0]?.id;
      if (!me) throw new Error("e2e account not found; nothing deleted");
      const files = (
        await client.query<{ id: string }>(
          `SELECT file_id AS id FROM cms_gallery_image WHERE album_id = ANY($1) UNION SELECT file_id FROM cms_download WHERE id = ANY($2) UNION SELECT cover_file_id FROM cms_post WHERE id = ANY($3) AND cover_file_id IS NOT NULL`,
          [created.albums, created.downloads, created.posts],
        )
      ).rows.map((r) => r.id);
      const step = async (table: string, sql: string, params: unknown[], expected: number) => {
        const n = (await client.query(sql, params)).rowCount ?? 0;
        if (n !== expected) throw new Error(`cleanup stopped (rolled back): ${table} ${n} of ${expected}`);
      };
      // Ownership: every captured row was created by this run's e2e account (else the counts differ → rollback).
      const images = (await client.query(`SELECT 1 FROM cms_gallery_image i JOIN cms_gallery_album a ON a.id = i.album_id WHERE i.album_id = ANY($1) AND a.created_by_id = $2`, [created.albums, me])).rowCount ?? 0;
      await step("cms_gallery_image", `DELETE FROM cms_gallery_image WHERE album_id = ANY($1) AND album_id IN (SELECT id FROM cms_gallery_album WHERE created_by_id = $2)`, [created.albums, me], images);
      await step("cms_gallery_album", `DELETE FROM cms_gallery_album WHERE id = ANY($1) AND created_by_id = $2`, [created.albums, me], created.albums.length);
      await step("cms_download", `DELETE FROM cms_download WHERE id = ANY($1) AND created_by_id = $2`, [created.downloads, me], created.downloads.length);
      await step("cms_post", `DELETE FROM cms_post WHERE id = ANY($1) AND created_by_id = $2`, [created.posts, me], created.posts.length);
      await step("stored_file", `DELETE FROM stored_file WHERE id = ANY($1) AND uploaded_by_id = $2`, [files, me], files.length);
      await client.query("COMMIT");
      console.log(`[e2e website] removed by exact id: ${JSON.stringify({ posts: created.posts.length, albums: created.albums.length, images, downloads: created.downloads.length, files: files.length })}`);
    } catch (e) {
      await client.query("ROLLBACK").catch(() => undefined);
      console.error("[e2e website] cleanup not done:", e instanceof Error ? e.message : "unknown");
      throw e; // KI-140: rows left on Test must fail the run, not just print a line
    } finally {
      await client.end();
    }
  });

  // One test per screen (each opens it at 3 widths with axe), so each stays inside the unchanged 60 s test limit.
  const homeHref = (browser: Browser) =>
    at360(browser, async (p) => {
      await p.goto("/erp/website/pages");
      return (await p.getByRole("link", { name: "Home" }).getAttribute("href"))!;
    });
  const screens: { label: string; path: (b: Browser) => Promise<string>; check: (p: Page) => Promise<void> }[] = [
    { label: "hub", path: async () => "/erp/website", check: (p) => expect(p.getByRole("heading", { name: "Website", level: 1 })).toBeVisible() },
    { label: "pages", path: async () => "/erp/website/pages", check: (p) => expect(p.getByRole("link", { name: "Home" })).toBeVisible() },
    { label: "page editor", path: homeHref, check: (p) => expect(p.getByLabel("Add a section")).toBeVisible() },
    { label: "add banner", path: async (b) => `${await homeHref(b)}/add?type=hero`, check: (p) => expect(p.getByRole("button", { name: "Add section" })).toBeVisible() },
    { label: "events", path: async () => "/erp/website/posts?kind=EVENT", check: (p) => expect(p.getByRole("heading", { name: "Events", level: 1 })).toBeVisible() },
    { label: "menus", path: async () => "/erp/website/menus", check: (p) => expect(p.getByRole("heading", { name: "Header menu" })).toBeVisible() },
  ];
  for (const s of screens) {
    test(`${s.label} renders at 360 / 768 / 1280 px without serious accessibility issues`, async ({ browser }, info) => {
      test.skip(info.project.name !== "desktop-chrome", "sets its own widths");
      await atEveryWidth(browser, await s.path(browser), s.label, s.check);
    });
  }

  test("notice: draft → publish → archive → delete", async ({ browser }, info) => {
    test.skip(info.project.name !== "desktop-chrome", "sets its own widths");
    const url = await at360(browser, async (p) => {
      await p.goto("/erp/website/posts/new?kind=NOTICE");
      await p.getByLabel("Title").fill(`${RUN} Synthetic notice`);
      await p.getByLabel("Text").fill("**Synthetic** e2e notice.");
      await p.getByRole("button", { name: "Save draft" }).click();
      await p.waitForURL((u) => recordPath("posts").test(u.pathname));
      const id = idFrom(p.url(), "posts")!;
      created.posts.push(id);
      await expect(status(p, "Draft saved")).toBeVisible();
      await anonymous(browser, async (a) => {
        expect((await a.goto("/notices"))?.status()).toBe(200);
        await expect(a.getByRole("link", { name: `${RUN} Synthetic notice` }), "a draft is never public").toHaveCount(0);
      });
      await p.getByRole("button", { name: "Publish" }).click();
      await expect(status(p, PUBLISHED)).toBeVisible();
      return `/erp/website/posts/${id}`;
    });
    await atEveryWidth(browser, url, "published notice", async (p) => {
      await expect(p.getByText("On the website")).toBeVisible();
    });
    const publicPath = await anonymous(browser, async (a) => {
      await a.goto("/notices");
      const link = a.getByRole("link", { name: `${RUN} Synthetic notice` });
      await expect(link).toBeVisible();
      await link.click();
      await a.waitForURL((u) => /^\/notices\/[a-z0-9-]+$/.test(u.pathname));
      await expect(a.getByRole("heading", { level: 1, name: `${RUN} Synthetic notice` })).toBeVisible();
      await expect(a.getByText("Synthetic", { exact: true })).toBeVisible(); // the **bold** markup rendered
      await checkPage(a, "public notice 360");
      return new URL(a.url()).pathname;
    });
    await at360(browser, async (p) => {
      await p.goto(url);
      await confirm(p, "Archive", "Archive");
      await expect(status(p, /^Archived\. It is no longer on the website\.$/)).toBeVisible();
      await expect(p.getByText("Archived", { exact: true }).first()).toBeVisible();
      await anonymous(browser, async (a) => {
        expect((await a.goto(publicPath))?.status(), "an archived notice is gone from the public site").toBe(404);
      });
      await confirm(p, "Delete", "Delete");
      await p.waitForURL((u) => u.pathname === "/erp/website/posts");
      await expect(p.getByRole("link", { name: `${RUN} Synthetic notice` })).toHaveCount(0);
    });
  });

  test("gallery: album → photo upload with a description → publish → delete", async ({ browser }, info) => {
    test.skip(info.project.name !== "desktop-chrome", "sets its own widths");
    const png = await sharp({ create: { width: 1200, height: 800, channels: 3, background: "#2a6f97" } }).png().toBuffer();
    const url = await at360(browser, async (p) => {
      await p.goto("/erp/website/gallery");
      await p.getByLabel("Title").fill(`${RUN} Synthetic album`);
      await p.getByRole("button", { name: "Create album" }).click();
      await p.waitForURL((u) => recordPath("gallery").test(u.pathname));
      const id = idFrom(p.url(), "gallery")!;
      created.albums.push(id);
      await p.getByLabel(/JPEG, PNG or WebP/).setInputFiles({ name: "synthetic.png", mimeType: "image/png", buffer: png });
      await p.getByLabel("Description", { exact: true }).fill("Synthetic blue test image");
      await p.getByRole("button", { name: "Upload photo" }).click();
      await expect(status(p, "Photo added")).toBeVisible();
      await expect(p.getByRole("img", { name: "Synthetic blue test image" })).toBeVisible();
      await p.getByRole("button", { name: "Publish" }).click();
      await expect(status(p, PUBLISHED)).toBeVisible();
      return `/erp/website/gallery/${id}`;
    });
    await atEveryWidth(browser, url, "album", async (p) => {
      await expect(p.getByText("On the website")).toBeVisible();
    });
    await at360(browser, async (p) => {
      await p.goto(url);
      await confirm(p, "Delete album", "Delete");
      await p.waitForURL((u) => u.pathname === "/erp/website/gallery");
    });
  });

  test("download: PDF upload (draft) → publish → delete", async ({ browser }, info) => {
    test.skip(info.project.name !== "desktop-chrome", "sets its own widths");
    await at360(browser, async (p) => {
      await p.goto("/erp/website/downloads");
      await p.getByLabel("Title").fill(`${RUN} Synthetic prospectus`);
      await p.getByLabel("PDF, up to 10 MB").setInputFiles({ name: "synthetic.pdf", mimeType: "application/pdf", buffer: tinyPdf() });
      await p.getByRole("button", { name: "Upload" }).click();
      await expect(status(p, "Download saved as a draft")).toBeVisible();
      await p.getByRole("link", { name: `${RUN} Synthetic prospectus` }).click();
      await p.waitForURL((u) => recordPath("downloads").test(u.pathname));
      created.downloads.push(idFrom(p.url(), "downloads")!);
      await p.getByRole("button", { name: "Publish" }).click();
      await expect(status(p, PUBLISHED)).toBeVisible();
      await checkPage(p, "download 360");
      await confirm(p, "Delete", "Delete");
      await p.waitForURL((u) => u.pathname === "/erp/website/downloads");
    });
  });
});
