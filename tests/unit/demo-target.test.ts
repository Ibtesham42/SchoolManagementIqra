import { describe, expect, it } from "vitest";
import { assertDemoShellClean, DEMO_LOAD, DEMO_LOGINS, DEMO_MIGRATE, readDemoPasswords, resolveDemoTarget } from "../../scripts/demo/target";
import * as D from "../../scripts/demo/data";

const ids = { demo: ["br-demo-aa-111111", "ep-demo-aa-111111"], dev: ["br-dev-bb-222222", "ep-dev-bb-222222"], test: ["br-test-cc-333333", "ep-test-cc-333333"], prod: ["br-prod-dd-444444", "ep-prod-dd-444444"] };
const url = (ep: string) => `postgresql://u:hidden-pw@${ep}-pooler.x.aws.neon.tech/db`;
const env = (over: Record<string, string> = {}) => ({
  DEMO_TARGET_BRANCH_ID: ids.demo[0], DEMO_TARGET_ENDPOINT_ID: ids.demo[1],
  SEED_TARGET_BRANCH_ID: ids.dev[0], SEED_TARGET_ENDPOINT_ID: ids.dev[1],
  TEST_TARGET_BRANCH_ID: ids.test[0], TEST_TARGET_ENDPOINT_ID: ids.test[1],
  FORBIDDEN_BRANCH_IDS: ids.prod[0], FORBIDDEN_ENDPOINT_IDS: ids.prod[1],
  DEMO_DATABASE_URL: url(ids.demo[1]), DEMO_DIRECT_URL: url(ids.demo[1]).replace("-pooler", ""),
  ...over,
});
const as = (who: keyof typeof ids) => env({ DEMO_TARGET_BRANCH_ID: ids[who][0], DEMO_TARGET_ENDPOINT_ID: ids[who][1], DEMO_DATABASE_URL: url(ids[who][1]) });

describe("demo commands: which database", () => {
  it("accepts only the named demo database, for loading and for migrations", () => {
    expect(resolveDemoTarget(env(), DEMO_LOAD).endpointId).toBe(ids.demo[1]);
    expect(resolveDemoTarget(env(), DEMO_MIGRATE).endpointId).toBe(ids.demo[1]);
  });
  it.each(["dev", "test", "prod"] as const)("refuses %s even when it is named as the demo target", (who) => {
    expect(() => resolveDemoTarget(as(who), DEMO_LOAD)).toThrow(/Refusing to run/);
  });
  it.each(["dev", "test", "prod"] as const)("refuses a connection string for %s, without printing it", (who) => {
    for (const [spec, name] of [[DEMO_LOAD, "DEMO_DATABASE_URL"], [DEMO_MIGRATE, "DEMO_DIRECT_URL"]] as const) {
      let message = "";
      try {
        resolveDemoTarget(env({ [name]: url(ids[who][1]) }), spec);
      } catch (e) {
        message = (e as Error).message;
      }
      expect(message).toMatch(/Refusing to run/);
      expect(message).not.toContain("hidden-pw");
    }
  });
  it.each(["SEED_TARGET_ENDPOINT_ID", "TEST_TARGET_ENDPOINT_ID", "FORBIDDEN_ENDPOINT_IDS", "FORBIDDEN_BRANCH_IDS"])("refuses when %s is missing: it can't refuse what isn't named", (name) => {
    expect(() => resolveDemoTarget(env({ [name]: "" }), DEMO_LOAD)).toThrow(/Refusing to run/);
  });
  it("refuses values set in the shell", () => {
    expect(() => assertDemoShellClean({ PATH: "x" })).not.toThrow();
    for (const k of ["DEMO_DATABASE_URL", "DATABASE_URL", "TEST_TARGET_BRANCH_ID", "FORBIDDEN_BRANCH_IDS"]) expect(() => assertDemoShellClean({ [k]: "x" })).toThrow(k);
  });
});

describe("demo passwords", () => {
  const passwords = () => Object.fromEntries(Object.keys(DEMO_LOGINS).map((k, i) => [`DEMO_PASSWORD_${k.toUpperCase()}`, `long-Passphrase-${i}-xyz`]));
  it("takes one good, different password per login", () => {
    expect(Object.keys(readDemoPasswords(passwords()))).toEqual(Object.keys(DEMO_LOGINS));
  });
  it("refuses missing, weak or shared passwords without printing them", () => {
    expect(() => readDemoPasswords({ ...passwords(), DEMO_PASSWORD_PARENT: "" })).toThrow(/DEMO_PASSWORD_PARENT: is not set/);
    expect(() => readDemoPasswords({ ...passwords(), DEMO_PASSWORD_TEACHER: "abc" })).toThrow(/DEMO_PASSWORD_TEACHER: Password must be/);
    expect(() => readDemoPasswords({ ...passwords(), DEMO_PASSWORD_TEACHER: "long-Passphrase-0-xyz" })).toThrow(/^(?!.*long-Passphrase).*different password/);
  });
});

describe("demo content", () => {
  it("is made up: one fake phone block, example.com, unique admission numbers, no Aadhaar-length numbers", () => {
    const students = D.demoStudents(2026);
    expect(students).toHaveLength(50);
    expect(new Set(students.map((s) => s.admissionNo)).size).toBe(50);
    expect(new Set(students.map((s) => `${s.firstName} ${s.lastName}`)).size).toBe(50);
    expect(students.every((s) => /^98000\d{5}$/.test(s.guardianPhone))).toBe(true);
    expect(D.PROFILE.email).toMatch(/@example\.com$/);
    expect(JSON.stringify(D)).not.toMatch(/\d{12}/);
  });
  it("school year and school days", () => {
    expect(D.sessionFor("2026-12-23")).toMatchObject({ name: "2026-27", startDate: "2026-04-01", endDate: "2027-03-31" });
    expect(D.sessionFor("2027-03-31").name).toBe("2026-27");
    expect(D.recentSchoolDays("2026-12-23", "2026-04-01", 3)).toEqual(["2026-12-18", "2026-12-21", "2026-12-22"]);
    expect(D.recentSchoolDays("2026-04-01", "2026-04-01", 10)).toEqual([]);
  });
});
