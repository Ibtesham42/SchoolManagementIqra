import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ALWAYS_OFF, playwrightEnv, SAVED_SESSIONS } from "../e2e/launcher-env";
import { leftovers, NOT_RUN, playwrightCounts, STAGE3, units, unsafeOutput } from "../e2e/stage3-runner";
import { auditParts, auditUrl, discover } from "../e2e/ui-audit-routes";
import { runFiles, type Deps } from "../integration/stage2-runner";
import type { Snapshot } from "../integration/stage2-table-check";

/** KI-140: the browser-test launcher and the Stage 3 runner. No database, no browser. */
const ROOT = join(__dirname, "..", "..");
const E2E = join(ROOT, "tests", "e2e");
const specs = readdirSync(E2E).filter((f) => f.endsWith(".spec.ts"));

describe("launcher environment", () => {
  const on = Object.fromEntries(ALWAYS_OFF.map((k) => [k, "1"]));
  it("the daily clean-up job and the seeded-admin sign-in stay off, whatever .env or the shell says", () => {
    const env = playwrightEnv({ ...on, SESSION_SECRET: "s" }, { ...on, NODE_ENV: "test" }, { baseUrl: "http://x", testUrl: "synthetic" });
    for (const k of ["E2E_RUN_DAILY_ALERTS", "CRON_SECRET", "E2E_SEED_ADMIN_USERNAME", "E2E_SEED_ADMIN_PASSWORD"]) expect(env[k], k).toBe(""); // "" and not missing: e2eEnv() would read .env
    expect(env).toMatchObject({ SESSION_SECRET: "s", E2E_TEST_BRANCH_ONLY: "1", E2E_DATABASE_URL: "synthetic" });
  });
  it("the launcher uses it, and refuses the switches in the shell", () => {
    const src = readFileSync(join(ROOT, "scripts", "e2e-test.ts"), "utf8");
    expect(src).toMatch(/const pwEnv = playwrightEnv\(/);
    expect(src).toMatch(/SHELL_FORBIDDEN = \[[^\]]*"E2E_RUN_DAILY_ALERTS"/);
  });
  it("every sign-in session a spec saves is cleared by setup and teardown", () => {
    const saved = specs.flatMap((f) => [...readFileSync(join(E2E, f), "utf8").matchAll(/playwright\/\.cache\/([\w-]+\.json)/g)].map((m) => m[1]!)).filter((f) => f !== "e2e-credentials.json");
    expect([...new Set(saved)].sort()).toEqual([...SAVED_SESSIONS].sort());
    for (const f of ["global-setup.ts", "global-teardown.ts"]) expect(readFileSync(join(E2E, f), "utf8"), f).toMatch(/SAVED_SESSIONS[\])]/);
  });
  it("a spec's own cleanup that fails also fails the run", () => {
    for (const f of specs) {
      const src = readFileSync(join(E2E, f), "utf8");
      expect((src.match(/cleanup not done/g) ?? []).length, f).toBe((src.match(/cleanup not done.*\r?\n\s+throw e;/g) ?? []).length);
    }
  });
});

describe("page audit", () => {
  it("fills ids and the query; no record means no address", () => {
    expect(auditUrl("/a", false, null)).toBe("/a");
    expect(auditUrl("/a/[id]/b/[x]", true, { id: "1", id2: "2" })).toBe("/a/1/b/2");
    expect(auditUrl("/a/[id]/add", true, { id: "1", query: "type=hero" })).toBe("/a/1/add?type=hero");
    expect(auditUrl("/a/[id]/b/[x]", true, { id: "1" })).toBeNull();
    expect(auditUrl("/a/[id]", true, null)).toBeNull();
  });
  it("every page is in exactly one part", () => {
    const erp = discover(join(ROOT, "src", "app"), "erp");
    const portal = discover(join(ROOT, "src", "app"), "portal");
    const parts = auditParts(erp).map((g) => new RegExp(g));
    const titles = [...erp.map((r) => `ui-audit.spec.ts KI-031 UI audit ERP pages (Super Admin) ERP ${r}`), ...portal.map((r) => `ui-audit.spec.ts KI-031 UI audit Portal pages (parent) Portal ${r}`)];
    expect(titles.length).toBeGreaterThan(170);
    expect(titles.filter((t) => parts.filter((p) => p.test(t)).length !== 1)).toEqual([]);
    for (const p of parts) expect(titles.filter((t) => p.test(t)).length).toBeLessThanOrEqual(45);
  });
});

describe("Stage 3 runner", () => {
  it("runs every spec except the two left out with a reason; phase7 and enquiries first, the audit last", () => {
    const u = units(ROOT);
    expect(new Set(u.map((x) => x.spec))).toEqual(new Set(specs.filter((s) => !(s in NOT_RUN))));
    expect(u.slice(0, 2).map((x) => x.id)).toEqual(["phase7.spec.ts", "enquiries.spec.ts"]);
    expect(u.at(-1)!.spec).toBe("ui-audit.spec.ts");
    expect(Object.keys(NOT_RUN).every((f) => specs.includes(f))).toBe(true);
    for (const f of Object.keys(NOT_RUN)) expect(STAGE3.notice).toContain(f);
  });
  it("reads Playwright's summary; tests that did not run count as failed", () => {
    expect(playwrightCounts("  \u001b[32m12 passed\u001b[39m (3.2m)\n  6 skipped\n")).toEqual({ passed: 12, failed: 0, skipped: 6 });
    expect(playwrightCounts("  2 failed\n    [desktop-chrome] › a\n  1 did not run\n  4 passed (1m)\n")).toEqual({ passed: 4, failed: 3, skipped: 0 });
  });
  it("recognises every message that means the database may not be as it was", () => {
    expect(unsafeOutput("[e2e] run 1a2b3c4d: removed by exact id {}\n[e2e:test] RESULT: some e2e tests FAILED")).toEqual([]);
    for (const line of ["[e2e enquiries] cleanup not done: x", "[e2e] phase 7 settings not restored: x", "[e2e:test] teardown by the launcher FAILED (x)", "[e2e:test] STOPPED: Playwright took longer than 60 min.", "[e2e:test] REFUSED: x"]) expect(unsafeOutput(line), line).toHaveLength(1);
    expect(leftovers(["e2e-run-ledger.json", "e2e-run-ledger-1.unreviewed.json", "phase7-settings.json", "e2e-server.log", "stage3a"])).toHaveLength(3);
  });

  const snap = (over: Partial<Snapshot> = {}): Snapshot => ({ readOnly: "on", tables: { admission_enquiry: { count: 0, hash: "a", content: "a" } }, auditLog: { maxId: "1", hashUpToMax: "h", hashUpToBase: "h" }, ki125: { users: { count: 24, hash: "k" } }, currentSession: "2026-27", ...over });
  const go = (output: string, after: Snapshot, exit = 0, left = 0) => {
    const ran: string[] = [];
    const deps: Deps = { runFile: (f) => (ran.push(f), { exit, output }), snapshot: () => after, ledgersLeft: () => left, record: () => {}, now: () => 0, counts: STAGE3.counts, unsafeOutput: STAGE3.unsafeOutput };
    return { ran, ...runFiles(["a", "b"], {}, snap(), deps) };
  };
  const ok = "[e2e:test] target verified (read-only)\n  3 passed (1m)\n";
  it("goes on after a pass or an ordinary failure, and stops before the next spec on anything unsafe", () => {
    expect(go(ok, snap())).toMatchObject({ ran: ["a", "b"], stopped: null });
    expect(go("target verified\n  1 failed\n  2 passed (1m)\n", snap(), 1)).toMatchObject({ ran: ["a", "b"], stopped: null, results: [{ outcome: "failed" }, { outcome: "failed" }] });
    const bad = [
      go(ok, snap({ tables: { admission_enquiry: { count: 1, hash: "b", content: "b" } } })),
      go(ok, snap({ currentSession: "E2E-ui-audit-X" })),
      go(ok, snap({ ki125: { users: { count: 23, hash: "z" } } })),
      go(ok, snap(), 0, 1),
      go(`${ok}[e2e website] cleanup not done: x\n`, snap()),
      go("  3 passed (1m)\n", snap()),
    ];
    for (const r of bad) expect(r).toMatchObject({ ran: ["a"], stopped: expect.stringContaining("a: ") });
  });
});
