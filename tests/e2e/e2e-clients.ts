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
 * Markers that identify rate-limit buckets created by the e2e run (src/lib/rate-limit.ts key format
 * `<rule>:<hash("rl:"+subject)>:[<hash("rlq:"+qualifier)>:]<window>`):
 *   - per-IP buckets: subject = hash(ip) (clientIpHash), and the (username, IP) buckets: qualifier = hash(ip);
 *   - per-subject buckets for e2e usernames and user ids (login failures, exports, uploads …).
 * Delete with ONLY_E2E_BUCKETS_SQL so real buckets (other IPs, other users) are never touched.
 */
export function e2eRateLimitMarkers(secret: string, subjects: readonly string[] = []): string[] {
  const markers: string[] = [];
  for (const ip of Object.values(E2E_CLIENT_IPS)) {
    const ipHash = hashIdentifierWith(secret, ip);
    markers.push(hashIdentifierWith(secret, `rl:${ipHash}`), hashIdentifierWith(secret, `rlq:${ipHash}`));
  }
  for (const s of subjects) markers.push(hashIdentifierWith(secret, `rl:${s}`));
  return markers;
}

/** $1 = e2eRateLimitMarkers(...). Hashes are 32 hex characters between colons, so a marker can't match by accident. */
export const ONLY_E2E_BUCKETS_SQL = `DELETE FROM rate_limit_bucket WHERE EXISTS (SELECT 1 FROM unnest($1::text[]) AS m WHERE position(':' || m || ':' in key) > 0)`;

/**
 * Security review 2026-12-06 L3: e2e records are recognised by PROVENANCE, not by name alone — a real account may be
 * called "e2e-…" (usernames allow dashes) and a real session "E2E-…". Fixture rows get ids `e2e` + 20 hex characters
 * (23 characters; the app's cuid2 ids are 24), so FIXTURE_ID_RE never matches an app-generated id.
 */
export const FIXTURE_ID_RE = "^e2e[0-9a-f]{20}$";

/**
 * e2e users: an `e2e-` username AND either a fixture id or created (audited `user.create`) by a fixture account — the
 * accounts admin.spec creates through the UI get normal ids. $1 = FIXTURE_ID_RE.
 */
export const E2E_USERS_WHERE = `username LIKE 'e2e-%' AND (id ~ $1 OR id IN (SELECT entity_id FROM audit_log WHERE action = 'user.create' AND entity_type = 'User' AND actor_id ~ $1))`;
