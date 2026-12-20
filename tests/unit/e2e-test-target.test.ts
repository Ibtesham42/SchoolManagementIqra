import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { assertRunIdentity, E2E_TEST_TARGET, resolveRunTarget, resolveSeedTarget, TargetGuardError } from "@/lib/db-target-guard";
import { bucketKey, RULES, subjectPrefix } from "@/lib/rate-limit";
import { hashIdentifier, hashIdentifierWith } from "@/lib/crypto";
import { E2E_CLIENT_IPS, e2eSubjectMarkers, FIXTURE_ID_RE } from "../e2e/e2e-clients";

vi.mock("@/lib/db", () => ({ prisma: {} }));

/**
 * `npm run test:e2e:test` (scripts/e2e-test.ts): Test branch only, and the e2e setup / teardown delete only the
 * rate-limit buckets of the e2e clients. Synthetic values; hosts use the reserved `.invalid` TLD.
 */
const DEV = { branch: "br-dev-bbbb2222", ep: "ep-dev-bbbb2222" };
const TEST = { branch: "br-test-cccc3333", ep: "ep-test-cccc3333" };
const PROD = { branch: "br-prod-aaaa1111", ep: "ep-prodn-aaaa1111" };
const SECRET = "SYNTHETIC-PASSWORD-MARKER";
const url = (ep: string) => `postgresql://neondb_owner:${SECRET}@${ep}-pooler.region.invalid/neondb?sslmode=verify-full`;
const env = (over: Record<string, string | undefined> = {}) => ({
  E2E_DATABASE_URL: url(TEST.ep),
  TEST_TARGET_BRANCH_ID: TEST.branch,
  TEST_TARGET_ENDPOINT_ID: TEST.ep,
  SEED_TARGET_BRANCH_ID: DEV.branch,
  SEED_TARGET_ENDPOINT_ID: DEV.ep,
  FORBIDDEN_BRANCH_IDS: PROD.branch,
  FORBIDDEN_ENDPOINT_IDS: PROD.ep,
  ...over,
});
const refusal = (fn: () => unknown): string => {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(TargetGuardError);
    const m = (e as Error).message;
    expect(m).not.toContain(SECRET);
    expect(m).not.toContain("region.invalid");
    return m;
  }
  throw new Error("expected a refusal");
};

describe("E2E_TEST_TARGET — e2e on the Test branch only", () => {
  it("accepts the allow-listed Test branch", () => {
    expect(resolveRunTarget(env(), E2E_TEST_TARGET)).toMatchObject({ branchId: TEST.branch, endpointId: TEST.ep });
  });
  it("refuses development: URL, or Test ids that are really development", () => {
    expect(refusal(() => resolveRunTarget(env({ E2E_DATABASE_URL: url(DEV.ep) }), E2E_TEST_TARGET))).toMatch(/does not point to TEST_TARGET_ENDPOINT_ID|DEVELOPMENT/);
    expect(refusal(() => resolveRunTarget(env({ TEST_TARGET_ENDPOINT_ID: DEV.ep, TEST_TARGET_BRANCH_ID: DEV.branch, E2E_DATABASE_URL: url(DEV.ep) }), E2E_TEST_TARGET))).toMatch(/DEVELOPMENT/);
  });
  it("refuses production", () => {
    expect(refusal(() => resolveRunTarget(env({ E2E_DATABASE_URL: url(PROD.ep) }), E2E_TEST_TARGET))).toMatch(/FORBIDDEN/);
    expect(refusal(() => resolveRunTarget(env({ TEST_TARGET_ENDPOINT_ID: PROD.ep, E2E_DATABASE_URL: url(PROD.ep) }), E2E_TEST_TARGET))).toMatch(/FORBIDDEN/);
  });
  it("fails closed when development or production ids are not configured (they could not be refused)", () => {
    expect(refusal(() => resolveRunTarget(env({ SEED_TARGET_ENDPOINT_ID: undefined }), E2E_TEST_TARGET))).toMatch(/SEED_TARGET/);
    expect(refusal(() => resolveRunTarget(env({ FORBIDDEN_ENDPOINT_IDS: undefined }), E2E_TEST_TARGET))).toMatch(/FORBIDDEN_ENDPOINT_IDS is not set/);
    expect(refusal(() => resolveRunTarget(env({ E2E_DATABASE_URL: undefined }), E2E_TEST_TARGET))).toMatch(/E2E_DATABASE_URL is not set/);
  });
  it("live check: the server must report exactly the Test branch and endpoint", () => {
    const target = resolveRunTarget(env(), E2E_TEST_TARGET);
    expect(() => assertRunIdentity({ branch: TEST.branch, endpoint: TEST.ep }, target, E2E_TEST_TARGET)).not.toThrow();
    refusal(() => assertRunIdentity({ branch: DEV.branch, endpoint: DEV.ep }, target, E2E_TEST_TARGET));
    refusal(() => assertRunIdentity({ branch: PROD.branch, endpoint: PROD.ep }, target, E2E_TEST_TARGET));
    refusal(() => assertRunIdentity({ branch: null, endpoint: null }, target, E2E_TEST_TARGET));
  });
});

describe("e2e rate-limit cleanup touches only the e2e clients' buckets", () => {
  const KEY = "synthetic-session-secret-for-unit-tests-0123456789";
  const saved = process.env.SESSION_SECRET;
  beforeAll(() => {
    process.env.SESSION_SECRET = KEY;
  });
  afterAll(() => {
    process.env.SESSION_SECRET = saved;
  });
  // Same matching as ONLY_MARKED_BUCKETS_SQL: a marker between colons.
  const matches = (key: string, markers: string[]) => markers.some((m) => key.includes(`:${m}:`));

  it("matches only buckets whose subject is one of the run's accounts (id or username), in any window", () => {
    const markers = e2eSubjectMarkers(KEY, ["e2e-1a2b3c4d-admin-pixel-7", "e2e1a2b3c4d0123456789ab"]);
    expect(matches(bucketKey(RULES.loginFailuresPerUser, "e2e-1a2b3c4d-admin-pixel-7", 1_000), markers)).toBe(true);
    expect(matches(bucketKey(RULES.export, "e2e1a2b3c4d0123456789ab", 1_000), markers)).toBe(true);
    expect(matches(bucketKey(RULES.export, "e2e1a2b3c4d0123456789ab", 9_999), markers)).toBe(true);
    expect(subjectPrefix(RULES.export, "e2e1a2b3c4d0123456789ab").endsWith(":")).toBe(true);
  });

  it("owner rule 2026-12-16: never matches buckets of the shared e2e client IPs or of another run's accounts", () => {
    const markers = e2eSubjectMarkers(KEY, ["e2e-1a2b3c4d-admin-pixel-7"]);
    const ipHash = hashIdentifier(E2E_CLIENT_IPS["pixel-7"]); // what clientIpHash() produces
    expect(matches(bucketKey(RULES.loginPerIp, ipHash, 1_000), markers)).toBe(false);
    expect(matches(bucketKey(RULES.loginPerUserIp, "e2e-1a2b3c4d-admin-pixel-7", 1_000, ipHash), markers)).toBe(true); // the run's own username
    expect(matches(bucketKey(RULES.loginPerUserIp, "someone-typed-this", 1_000, ipHash), markers)).toBe(false);
    expect(matches(bucketKey(RULES.loginFailuresPerUser, "e2e-99999999-admin-pixel-7", 1_000), markers)).toBe(false); // an earlier run
    expect(matches(bucketKey(RULES.loginFailuresPerUser, "e2e-admin-pixel-7", 1_000), markers)).toBe(false); // pre-ledger naming
  });

  it("never matches a real client's or a real user's buckets", () => {
    const markers = e2eSubjectMarkers(KEY, ["e2e-1a2b3c4d-admin-pixel-7"]);
    const realIp = hashIdentifier("203.0.113.7");
    expect(matches(bucketKey(RULES.loginPerIp, realIp, 1_000), markers)).toBe(false);
    expect(matches(bucketKey(RULES.loginPerUserIp, "principal", 1_000, realIp), markers)).toBe(false);
    expect(matches(bucketKey(RULES.loginFailuresPerUser, "principal", 1_000), markers)).toBe(false);
    expect(matches(bucketKey(RULES.export, "real-user-id", 1_000), markers)).toBe(false);
  });
});

describe("review 2026-12-06 fixes", () => {
  it("L1: a URL whose query redirects the host is refused (e2e, integration and seed guards)", () => {
    const viaHost = `${url(TEST.ep)}&host=${DEV.ep}-pooler.region.invalid`;
    expect(refusal(() => resolveRunTarget(env({ E2E_DATABASE_URL: viaHost }), E2E_TEST_TARGET))).toMatch(/"host" query parameter/);
    expect(refusal(() => resolveRunTarget(env({ E2E_DATABASE_URL: `${url(TEST.ep)}&hostaddr=192.0.2.1` }), E2E_TEST_TARGET))).toMatch(/"hostaddr"/);
    expect(refusal(() => resolveRunTarget(env({ E2E_DATABASE_URL: `${url(TEST.ep)}&options=endpoint%3D${DEV.ep}` }), E2E_TEST_TARGET))).toMatch(/options endpoint/);
    expect(refusal(() => resolveRunTarget(env({ E2E_DATABASE_URL: `${url(TEST.ep)}&options=-c%20endpoint%3D${PROD.ep}` }), E2E_TEST_TARGET))).toMatch(/options endpoint/);
    expect(refusal(() => resolveRunTarget(env({ E2E_DATABASE_URL: `${url(TEST.ep)}&options=project%3D${DEV.ep}` }), E2E_TEST_TARGET))).toMatch(/options endpoint/); // older Neon form
    // the allow-listed endpoint in options is fine (Neon's SNI fallback)
    expect(resolveRunTarget(env({ E2E_DATABASE_URL: `${url(TEST.ep)}&options=endpoint%3D${TEST.ep}` }), E2E_TEST_TARGET).endpointId).toBe(TEST.ep);
    const seedEnv = { DATABASE_URL: `${url(DEV.ep)}&host=${PROD.ep}.region.invalid`, TEST_DATABASE_URL: url(TEST.ep), SEED_TARGET_BRANCH_ID: DEV.branch, SEED_TARGET_ENDPOINT_ID: DEV.ep, FORBIDDEN_BRANCH_IDS: PROD.branch, FORBIDDEN_ENDPOINT_IDS: PROD.ep };
    expect(refusal(() => resolveSeedTarget(seedEnv))).toMatch(/DATABASE_URL has a "host" query parameter/);
  });

  it("L3: fixture ids match FIXTURE_ID_RE, app-generated cuid2 ids never do", () => {
    const re = new RegExp(FIXTURE_ID_RE);
    expect(re.test(`e2e${"ab12".repeat(5)}`)).toBe(true); // e2e + 20 hex, as global-setup / portal-fixture make them
    expect(re.test("k0ah1u51i8r2f1w34djxcngn")).toBe(false); // a real role id seen on Test (cuid2, 24 chars)
    expect(re.test(`e2e${"ab12".repeat(5)}x`)).toBe(false); // 24 characters, the cuid2 length
    expect(re.test("e2eabcdefghijklmnopqrstu")).toBe(false); // a cuid2 that happens to start with "e2e"
  });

  it("I4: hashIdentifierWith refuses an empty secret", () => {
    expect(() => hashIdentifierWith("", "x")).toThrow(/empty secret/);
  });
});
