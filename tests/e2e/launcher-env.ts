/**
 * Environment the Test-branch launcher (scripts/e2e-test.ts) gives Playwright. Pure, so the safety rule has a unit test
 * (KI-140): the switches below are ALWAYS off, whatever `.env` or the shell says. They are set to "" rather than removed,
 * because global-setup's e2eEnv() falls back to `.env` for a name that is missing.
 */
export const ALWAYS_OFF = [
  "E2E_RUN_DAILY_ALERTS", // phase7.spec would call the real daily clean-up: it deletes expired rows of everyone (KI-135)
  "CRON_SECRET", // no browser test needs the real secret, so none can start that job
  "E2E_SEED_ADMIN_USERNAME", // seeded-admin.spec would sign in to a real Super Admin account on Test
  "E2E_SEED_ADMIN_PASSWORD",
  "E2E_DEGRADED_BASE_URL", // degraded.spec needs its own server without a database, never this launcher
  "E2E_CRON_SECRET",
] as const;

export function playwrightEnv(fileEnv: Record<string, string>, shell: NodeJS.ProcessEnv, run: { baseUrl: string; testUrl: string }): NodeJS.ProcessEnv {
  return {
    ...fileEnv,
    ...shell,
    E2E_BASE_URL: run.baseUrl,
    E2E_DATABASE_URL: run.testUrl,
    E2E_TEST_BRANCH_ONLY: "1",
    E2E_TEST_TIMEOUT_MS: "60000",
    FORCE_COLOR: "1",
    ...Object.fromEntries(ALWAYS_OFF.map((k) => [k, ""])),
  };
}

/** What a teardown run by the launcher itself needs from `.env`: the target allow-lists and the rate-limit key. */
export const TEARDOWN_KEYS = ["TEST_TARGET_BRANCH_ID", "TEST_TARGET_ENDPOINT_ID", "SEED_TARGET_BRANCH_ID", "SEED_TARGET_ENDPOINT_ID", "FORBIDDEN_BRANCH_IDS", "FORBIDDEN_ENDPOINT_IDS", "SESSION_SECRET"] as const;

/** Sign-in sessions the specs save in playwright/.cache. Setup and teardown both remove all of them. */
export const SAVED_SESSIONS = [
  "ui-audit-admin.json", "ui-audit-parent.json", "transport-admin.json", "marks-admin.json", "phase7-admin.json", "phase7-checker.json",
  "website-admin.json", "enquiries-admin.json", "public-details-admin.json",
] as const;
