import { defineConfig, devices } from "@playwright/test";
import { E2E_CLIENT_IPS } from "./tests/e2e/e2e-clients";

/**
 * E2E against a running production build (`next build` → standalone server).
 * E2E_BASE_URL points at it; the server's DATABASE_URL must be a development/test database —
 * global-setup creates disposable e2e users there. Never point this at production.
 */
const baseURL = process.env.E2E_BASE_URL ?? "http://localhost:3123";

export default defineConfig({
  testDir: "tests/e2e",
  globalSetup: "./tests/e2e/global-setup.ts",
  globalTeardown: "./tests/e2e/global-teardown.ts",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  // Per-test limit: 30 s by default; `npm run test:e2e:test` sets 60 s because every step crosses the network to the remote
  // Neon Test branch (measured 2026-12-06: sign-in ~2 s, create user ~4 s, an axe scan in WebKit up to ~12 s).
  timeout: Number(process.env.E2E_TEST_TIMEOUT_MS ?? 30_000),
  reporter: [["list"]],
  use: { baseURL, trace: "retain-on-failure" },
  projects: [
    // Each project gets its own simulated client IP so the per-IP rate limiter treats them as separate clients.
    { name: "desktop-chrome", use: { ...devices["Desktop Chrome"], extraHTTPHeaders: { "x-forwarded-for": E2E_CLIENT_IPS["desktop-chrome"] } } },
    { name: "pixel-7", use: { ...devices["Pixel 7"], extraHTTPHeaders: { "x-forwarded-for": E2E_CLIENT_IPS["pixel-7"] } } },
    { name: "iphone-14", use: { ...devices["iPhone 14"], extraHTTPHeaders: { "x-forwarded-for": E2E_CLIENT_IPS["iphone-14"] } } },
  ],
});
