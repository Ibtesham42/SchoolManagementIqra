import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { assertProductionShellClean, PROD_MIGRATE, PROD_SEED, readProductionAdmin, resolveProductionTarget } from "../../scripts/production/target";

const ids = { prod: ["br-prod-dd-444444", "ep-prod-dd-444444"], dev: ["br-dev-bb-222222", "ep-dev-bb-222222"], test: ["br-test-cc-333333", "ep-test-cc-333333"] };
const pooled = (ep: string) => `postgresql://u:hidden-pw@${ep}-pooler.x.aws.neon.tech/db`;
const direct = (ep: string) => `postgresql://u:hidden-pw@${ep}.x.aws.neon.tech/db`;
const env = (over: Record<string, string> = {}) => ({
  PROD_TARGET_BRANCH_ID: ids.prod[0], PROD_TARGET_ENDPOINT_ID: ids.prod[1],
  SEED_TARGET_BRANCH_ID: ids.dev[0], SEED_TARGET_ENDPOINT_ID: ids.dev[1],
  TEST_TARGET_BRANCH_ID: ids.test[0], TEST_TARGET_ENDPOINT_ID: ids.test[1],
  FORBIDDEN_BRANCH_IDS: `${ids.dev[0]},${ids.test[0]}`, FORBIDDEN_ENDPOINT_IDS: `${ids.dev[1]},${ids.test[1]}`,
  PROD_DATABASE_URL: pooled(ids.prod[1]), PROD_DIRECT_URL: direct(ids.prod[1]),
  ...over,
});

describe("Production commands: which database", () => {
  it("accepts only the named Production database", () => {
    expect(resolveProductionTarget(env(), PROD_SEED).endpointId).toBe(ids.prod[1]);
    expect(resolveProductionTarget(env(), PROD_MIGRATE).endpointId).toBe(ids.prod[1]);
  });
  it.each(["dev", "test"] as const)("refuses %s, as a target or as a connection string, without printing it", (who) => {
    // Not in the forbidden list either: the separate Development / Test rules must refuse on their own.
    const other = { FORBIDDEN_BRANCH_IDS: "br-other-ee-555555", FORBIDDEN_ENDPOINT_IDS: "ep-other-ee-555555" };
    expect(() => resolveProductionTarget(env({ ...other, PROD_TARGET_BRANCH_ID: ids[who][0], PROD_TARGET_ENDPOINT_ID: ids[who][1], PROD_DATABASE_URL: pooled(ids[who][1]) }), PROD_SEED)).toThrow(/Refusing to run/);
    for (const [spec, over] of [[PROD_SEED, { PROD_DATABASE_URL: pooled(ids[who][1]) }], [PROD_MIGRATE, { PROD_DIRECT_URL: direct(ids[who][1]) }]] as const) {
      expect(() => resolveProductionTarget(env(over), spec)).toThrow(/^(?!.*hidden-pw).*Refusing to run/);
    }
  });
  it.each(["SEED_TARGET_ENDPOINT_ID", "TEST_TARGET_ENDPOINT_ID", "FORBIDDEN_ENDPOINT_IDS", "PROD_TARGET_BRANCH_ID"])("refuses when %s is missing", (name) => {
    expect(() => resolveProductionTarget(env({ [name]: "" }), PROD_SEED)).toThrow(/Refusing to run/);
  });
  it("refuses swapped pooled and direct addresses", () => {
    expect(() => resolveProductionTarget(env({ PROD_DATABASE_URL: direct(ids.prod[1]) }), PROD_SEED)).toThrow(/pooled/);
    expect(() => resolveProductionTarget(env({ PROD_DIRECT_URL: pooled(ids.prod[1]) }), PROD_MIGRATE)).toThrow(/direct/);
  });
  it("refuses values set in the shell", () => {
    expect(() => assertProductionShellClean({ PATH: "x" })).not.toThrow();
    for (const k of ["PROD_DATABASE_URL", "DATABASE_URL", "DIRECT_URL", "FORBIDDEN_BRANCH_IDS"]) expect(() => assertProductionShellClean({ [k]: "x" })).toThrow(k);
  });
  it.each(["migrate", "seed"])("%s does nothing without the confirmation flag", (command) => {
    const r = spawnSync(process.execPath, ["node_modules/tsx/dist/cli.mjs", "scripts/production.ts", command], { encoding: "utf8" });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("--confirm-production");
  }, 30_000);
});

describe("first Super Admin", () => {
  it("needs a username and a good password, never printed", () => {
    expect(readProductionAdmin({ PROD_ADMIN_USERNAME: " Owner ", PROD_ADMIN_PASSWORD: "long-Passphrase-1-xyz" }).username).toBe("owner");
    expect(() => readProductionAdmin({ PROD_ADMIN_USERNAME: "owner" })).toThrow(/must be set/);
    expect(() => readProductionAdmin({ PROD_ADMIN_USERNAME: "owner", PROD_ADMIN_PASSWORD: "abc" })).toThrow(/PROD_ADMIN_PASSWORD: Password must be/);
  });
});
