import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { deploymentProblems } from "@/lib/deploy-target";
import { newStorageKey } from "@/lib/storage/storage-driver";
import { documentMaxMb } from "@/lib/storage/upload-limits";
import { VercelBlobDriver } from "@/lib/storage/vercel-blob";

/** Vercel hosting (ADR-062): start-up refusals, private file store, upload limit, daily job, deployment files. Offline. */
const blob = vi.hoisted(() => {
  class BlobNotFoundError extends Error {}
  return { put: vi.fn(), get: vi.fn(), del: vi.fn(), head: vi.fn(), list: vi.fn(), BlobNotFoundError };
});
vi.mock("@vercel/blob", () => blob);
const nav = vi.hoisted(() => ({ outdated: false }));
vi.mock("next/navigation", () => ({ unstable_isUnrecognizedActionError: () => nav.outdated }));

const root = join(__dirname, "..", "..");
const file = (p: string) => readFileSync(join(root, p), "utf8");
const DEMO = "ep-demo-school-111111";
const PROD = "ep-prod-school-999999";
const SECRET = "very-secret-value";
const good = (): Record<string, string | undefined> => ({
  APP_DATABASE_ENDPOINT_ID: DEMO,
  FORBIDDEN_ENDPOINT_IDS: PROD,
  DATABASE_URL: `postgresql://u:${SECRET}@${DEMO}-pooler.ap-southeast-1.aws.neon.tech/db`,
  DIRECT_URL: "postgresql://placeholder:placeholder@localhost:5432/placeholder",
  PRIVATE_STORAGE_DRIVER: "vercel-blob",
  NEXT_SERVER_ACTIONS_ENCRYPTION_KEY: randomBytes(32).toString("base64"),
});
const preview = { platform: "vercel", env: "preview" };

describe("start-up rules on Vercel", () => {
  it("a correct Preview starts, and nothing applies off Vercel", () => {
    expect(deploymentProblems(good(), preview)).toEqual([]);
    expect(deploymentProblems({}, { platform: "", env: "" })).toEqual([]);
  });

  it.each<[string, Record<string, string | undefined>, RegExp]>([
    ["Production database", { DATABASE_URL: `postgresql://u:${SECRET}@${PROD}-pooler.x.aws.neon.tech/db` }, /DATABASE_URL: points to a forbidden/],
    ["another database", { DATABASE_URL: `postgresql://u:${SECRET}@ep-other-one-222222-pooler.x.aws.neon.tech/db` }, /is not the endpoint/],
    ["direct address", { DATABASE_URL: `postgresql://u:${SECRET}@${DEMO}.x.aws.neon.tech/db` }, /must be the pooled address/],
    ["redirecting address", { DATABASE_URL: `postgresql://u:${SECRET}@${DEMO}-pooler.x.aws.neon.tech/db?host=${PROD}` }, /query parameter/],
    ["no database", { DATABASE_URL: "" }, /not a valid URL/],
    ["Production not listed", { FORBIDDEN_ENDPOINT_IDS: "" }, /must list the Production/],
    ["endpoint named and forbidden", { FORBIDDEN_ENDPOINT_IDS: DEMO }, /is listed in FORBIDDEN/],
    ["endpoint not named", { APP_DATABASE_ENDPOINT_ID: "" }, /APP_DATABASE_ENDPOINT_ID: must name/],
    ["real migration address", { DIRECT_URL: `postgresql://u:${SECRET}@${DEMO}.x.aws.neon.tech/db` }, /DIRECT_URL: must be the documented placeholder/],
    ["local file storage", { PRIVATE_STORAGE_DRIVER: "local" }, /must be vercel-blob/],
    ["no form key", { NEXT_SERVER_ACTIONS_ENCRYPTION_KEY: "short" }, /NEXT_SERVER_ACTIONS_ENCRYPTION_KEY/],
    ["seed password present", { SEED_SUPERADMIN_PASSWORD: SECRET }, /SEED_SUPERADMIN_PASSWORD: must not be set/],
    ["test database present", { TEST_DATABASE_URL: SECRET }, /TEST_DATABASE_URL: must not be set/],
  ])("refuses: %s (and never prints a value)", (_name, over, message) => {
    const text = deploymentProblems({ ...good(), ...over }, preview).join("\n");
    expect(text).toMatch(message);
    expect(text).not.toContain(SECRET);
  });

  it("refuses an unknown kind of deployment", () => {
    expect(deploymentProblems(good(), { platform: "vercel", env: "development" }).join()).toMatch(/only Preview and Production/);
  });
});

describe("Vercel Blob driver", () => {
  beforeEach(() => vi.clearAllMocks());
  const driver = new VercelBlobDriver();
  const key = newStorageKey("PRIVATE");

  it("stores privately, under the exact key, never replacing a file", async () => {
    await driver.put(key, new Uint8Array([1, 2]));
    expect(blob.put).toHaveBeenCalledWith(key, expect.any(Buffer), { access: "private", addRandomSuffix: false, allowOverwrite: false, contentType: "application/octet-stream" });
  });
  it("reads bytes back, and a missing file is an error", async () => {
    blob.get.mockResolvedValueOnce({ stream: new Response(new Uint8Array([7, 8, 9])).body });
    expect([...(await driver.get(key))]).toEqual([7, 8, 9]);
    expect(blob.get).toHaveBeenCalledWith(key, { access: "private", useCache: false });
    blob.get.mockResolvedValueOnce(null);
    await expect(driver.get(key)).rejects.toThrow("not found");
  });
  it("an outage is never reported as a missing file", async () => {
    blob.head.mockResolvedValueOnce({});
    expect(await driver.exists(key)).toBe(true);
    blob.head.mockRejectedValueOnce(new blob.BlobNotFoundError());
    expect(await driver.exists(key)).toBe(false);
    blob.head.mockRejectedValueOnce(new Error("store down"));
    await expect(driver.exists(key)).rejects.toThrow("store down");
  });
  it("lists every page of private files, ignores other names, and stops at the limit", async () => {
    const other = newStorageKey("PRIVATE");
    const at = new Date("2026-12-01T00:00:00Z");
    const pages = () => {
      blob.list.mockResolvedValueOnce({ blobs: [{ pathname: key, uploadedAt: at }, { pathname: "private/odd-name", uploadedAt: at }], hasMore: true, cursor: "c1" });
      blob.list.mockResolvedValueOnce({ blobs: [{ pathname: other, uploadedAt: at }], hasMore: false });
    };
    pages();
    expect((await driver.listPrivate(10)).map((b) => b.key)).toEqual([key, other]);
    expect(blob.list.mock.calls[1][0]).toMatchObject({ prefix: "private/", cursor: "c1" });
    pages();
    expect(await driver.listPrivate(1)).toHaveLength(1);
  });
  it("refuses keys the app didn't make, before contacting the store", async () => {
    await expect(driver.put("../secret", new Uint8Array())).rejects.toThrow("Invalid storage key");
    await expect(driver.delete("private/x")).rejects.toThrow("Invalid storage key");
    expect(blob.put).not.toHaveBeenCalled();
    expect(blob.del).not.toHaveBeenCalled();
  });
});

describe("limits, daily job, error page and deployment files", () => {
  it("documents: 4 MB on Vercel (its request limit is 4.5 MB), 10 MB elsewhere", () => {
    expect([documentMaxMb("vercel"), documentMaxMb("")]).toEqual([4, 10]);
  });
  it("the daily job answers GET exactly like POST: refused without the secret", async () => {
    const { GET, POST } = await import("@/app/api/cron/cleanup/route");
    expect(GET).toBe(POST);
    expect((await GET(new Request("http://localhost/api/cron/cleanup"))).status).toBe(401);
    expect((await GET(new Request("http://localhost/api/cron/cleanup", { headers: { authorization: "Bearer wrong" } }))).status).toBe(401);
  });
  it("an out-of-date page says so and offers Reload; any other error keeps the general message", async () => {
    const { default: ErrorPage } = await import("@/app/error");
    const html = () => renderToStaticMarkup(createElement(ErrorPage, { error: Object.assign(new Error("internal detail"), { digest: "abc" }), reset: () => {} }));
    nav.outdated = true;
    expect(html()).toMatch(/This page is out of date.*Reload/);
    nav.outdated = false;
    expect(html()).toMatch(/temporarily unavailable.*Reference: abc.*Try again/);
    expect(html()).not.toContain("internal detail");
  });
  it("a push never deploys, no job is scheduled, and local settings are never uploaded", () => {
    const v = JSON.parse(file("vercel.json"));
    expect(v.git.deploymentEnabled).toBe(false);
    expect(v.crons).toBeUndefined();
    expect(v.installCommand).toBe("npm ci");
    expect(v.buildCommand).toBe("npm run build"); // never a migration or a seed
    expect(file(".vercelignore").split(/\r?\n/)).toEqual(expect.arrayContaining([".env", ".env.*", ".claude", "tests"]));
  });
});
