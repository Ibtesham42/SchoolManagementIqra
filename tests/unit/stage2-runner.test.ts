import { describe, expect, it } from "vitest";
import { inRun, planResume, runFiles, unprovenFirst, type Deps, type FileRun, type Result, type RunInfo } from "../integration/stage2-runner";
import type { Snapshot } from "../integration/stage2-table-check";

/** The Stage 2 runner with stand-ins only: no Vitest child, no database. */
const base = (): Snapshot => ({
  readOnly: "on",
  tables: { guardian: { count: 15, hash: "g", content: "g" }, audit_log: { count: 10, hash: "a", content: "a" } },
  auditLog: { maxId: "10", hashUpToMax: "a", hashUpToBase: "a" },
  ki125: { users: { count: 24, hash: "k" } },
  currentSession: "2026-27",
});
const OK: FileRun = { exit: 0, output: "target verified\n      Tests  4 passed (4)\n" };
const FAIL: FileRun = { exit: 1, output: "target verified\n      Tests  1 failed | 3 passed (4)\n" };
const files = ["a.test.ts", "b.test.ts", "c.test.ts"];
const hashes = { "a.test.ts": "ha", "b.test.ts": "hb", "c.test.ts": "hc" };
function go(second: { run?: FileRun; snap?: ((s: Snapshot) => void) | null; ledgers?: number }) {
  const ran: string[] = [];
  const recorded: Result[] = [];
  const atB = () => ran.at(-1) === "b.test.ts";
  const deps: Deps = {
    runFile: (f) => (ran.push(f), atB() ? (second.run ?? OK) : OK),
    snapshot: () => {
      const s = base();
      if (atB() && second.snap === null) return null;
      if (atB() && second.snap) second.snap(s);
      return s;
    },
    ledgersLeft: () => (atB() ? (second.ledgers ?? 0) : 0),
    record: (r) => recorded.push(r),
    now: () => 0,
  };
  return { ...runFiles(files, hashes, base(), deps), ran, recorded };
}

describe("Stage 2 runner", () => {
  it("a clean run executes every file once, in order", () => {
    const r = go({});
    expect(r.ran).toEqual(files);
    expect(r.stopped).toBeNull();
    expect(r.recorded.map((x) => x.outcome)).toEqual(["passed", "passed", "passed"]);
  });

  it("an ordinary test failure with clean cleanup is recorded, not retried, and the run goes on", () => {
    const r = go({ run: FAIL });
    expect(r.ran).toEqual(files);
    expect(r.stopped).toBeNull();
    expect(r.results[1]).toMatchObject({ outcome: "failed", failed: 1, passed: 3, tables: "OK" });
  });

  it("a file in which nothing passed is never a pass", () => {
    expect(go({ run: { exit: 0, output: "target verified\n      Tests  4 skipped (4)\n" } }).results[1]!.outcome).toBe("failed");
  });

  const unsafe: [string, Parameters<typeof go>[0]][] = [
    ["an extra row", { snap: (s) => void (s.tables.guardian!.count = 18) }],
    ["a missing row", { snap: (s) => void (s.tables.guardian!.count = 14) }],
    ["a changed record with the same count", { snap: (s) => void (s.tables.guardian = { count: 15, hash: "x", content: "x" }) }],
    ["a KI-125 change", { snap: (s) => void (s.ki125.users!.hash = "x") }],
    ["a change in audit history", { snap: (s) => void (s.auditLog.hashUpToBase = "x") }],
    ["another current session", { snap: (s) => void (s.currentSession = null) }],
    ["a failed snapshot", { snap: null }],
    ["a ledger left behind", { ledgers: 1 }],
    ["a stopped cleanup", { run: { exit: 1, output: `${FAIL.output}[cleanup x] STOPPED: user removed 1` } }],
    ["an unverified target", { run: { exit: 0, output: "      Tests  4 passed (4)\n" } }],
    ["a test failure together with an extra row", { run: FAIL, snap: (s) => void (s.tables.guardian!.count = 16) }],
  ];
  it.each(unsafe)("%s stops the run: the next file never starts", (_name, second) => {
    const r = go(second);
    expect(r.ran).toEqual(["a.test.ts", "b.test.ts"]);
    expect(r.stopped).toContain("b.test.ts");
    expect(r.recorded.at(-1)!.outcome).toBe("unsafe");
  });

  it("leaves out only the owner-gated tools and the assistant suite", () => {
    expect(["ki118-x.test.ts", "ki120-x.test.ts", "ledger-leftovers.test.ts", "e2e-baseline.test.ts", "assistant.test.ts", "run-ledger.ts"].some(inRun)).toBe(false);
    expect(["academic.test.ts", "library-m2.test.ts"].every(inRun)).toBe(true);
  });
});

describe("Stage 2 resume", () => {
  const info = (over: Partial<RunInfo> = {}): RunInfo => ({ kind: "stage2-run", branch: "b", commit: "c", shared: "s", tests: hashes, vitest: "real", startedAt: "t", ...over });
  const passed = (file: keyof typeof hashes, over: Partial<Result> = {}): Result => ({ file, sha256: hashes[file], exit: 0, passed: 4, failed: 0, skipped: 0, seconds: 1, ledgersLeft: 0, tables: "OK", notes: [], outcome: "passed", ...over });
  const plan = (results: Result[], over: Partial<RunInfo> = {}, then: Partial<RunInfo> = {}, before = base()) => planResume({ info: info(then), results, before: base() }, { info: info(over), before });

  it("carries over proven passes and runs the rest", () => {
    const p = plan([passed("a.test.ts"), passed("b.test.ts", { outcome: "failed", failed: 1 })]);
    expect(p.problems).toEqual([]);
    expect(p.carried.map((r) => r.file)).toEqual(["a.test.ts"]);
    expect(p.toRun).toEqual(["b.test.ts", "c.test.ts"]);
  });

  it("unproven-first changes only the order: every file still runs", () => {
    expect(unprovenFirst(files, [passed("a.test.ts"), passed("b.test.ts", { outcome: "failed" })])).toEqual(["b.test.ts", "c.test.ts", "a.test.ts"]);
    expect(unprovenFirst(files, [])).toEqual(files);
  });

  it("an edited test file, or a pass without full evidence, runs again", () => {
    expect(plan([passed("a.test.ts")], { tests: { ...hashes, "a.test.ts": "new" } }).toRun).toEqual(files);
    for (const bad of [{ tables: "NONE" }, { ledgersLeft: 1 }, { sha256: "" }, { sha256: "other" }, { passed: 0 }, { exit: 1 }] as Partial<Result>[]) expect(plan([passed("a.test.ts", bad)]).toRun, JSON.stringify(bad)).toEqual(files);
  });

  it("refuses another branch, commit, shared code, a rehearsal, or a changed database", () => {
    for (const over of [{ branch: "x" }, { commit: "x" }, { shared: "x" }]) expect(plan([], over).problems, JSON.stringify(over)).toHaveLength(1);
    expect(plan([], {}, { vitest: "stand-in" }).problems).toHaveLength(1);
    expect(plan([], { shared: "" }, { shared: "" }).problems).toHaveLength(1);
    const db = base();
    db.tables.guardian!.count = 18;
    expect(plan([], {}, {}, db).problems).toEqual(["database baseline: guardian: 15 → 18 rows (unexplained)"]);
  });
});
