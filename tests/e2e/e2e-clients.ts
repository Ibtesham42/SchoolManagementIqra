import { hashIdentifierWith } from "../../src/lib/crypto";

/**
 * Simulated client IPs, one per Playwright project (sent as X-Forwarded-For, see playwright.config.ts) so the per-IP
 * rate limiter treats the three devices as separate clients. 198.51.100.0/24 is TEST-NET-2 (RFC 5737): no real
 * client ever has these addresses, so a rate-limit bucket keyed by one of them was created by an e2e run.
 */
export const E2E_CLIENT_IPS = {
  "desktop-chrome": "198.51.100.11",
  "pixel-7": "198.51.100.12",
  "iphone-14": "198.51.100.13",
  // KI-031 UI audit (ui-audit.spec): its own client so its sign-ins never count against the device projects.
  "ui-audit": "198.51.100.14",
} as const;

/**
 * Owner rule (2026-12-16): the teardown removes only rate-limit buckets whose SUBJECT is one of this run's accounts (user
 * id or username, src/lib/rate-limit.ts key format `<rule>:<hash("rl:"+subject)>:…`). Buckets keyed by the e2e client
 * IPs are shared by every run and are left to expire (never deleted by the e2e harness).
 */
export function e2eSubjectMarkers(secret: string, subjects: readonly string[]): string[] {
  return subjects.map((s) => hashIdentifierWith(secret, `rl:${s}`));
}

/** $1 = e2eSubjectMarkers(...). Hashes are 32 hex characters between colons, so a marker can't match by accident. */
export const ONLY_MARKED_BUCKETS_SQL = `DELETE FROM rate_limit_bucket WHERE EXISTS (SELECT 1 FROM unnest($1::text[]) AS m WHERE position(':' || m || ':' in key) > 0)`;

/**
 * Read only: e2e fixture ids are `e2e` + 20 hex characters (23; the app's cuid2 ids are 24). Since 2026-12-16 the first 8
 * hex are the run id (run-ledger.ts). Never used to choose rows to DELETE.
 */
export const FIXTURE_ID_RE = "^e2e[0-9a-f]{20}$";
