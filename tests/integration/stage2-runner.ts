import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { compareSnapshots, type Snapshot } from "./stage2-table-check";

/**
 * KI-118 Stage 2: every integration file, ONE AT A TIME, on the Neon Test branch. OWNER APPROVAL NEEDED FOR EACH START.
 *
 *   npx tsx tests/integration/stage2-runner.ts <new output folder> [--resume <earlier output folder> | --unproven-first <earlier output folder>]
 *
 * After every file a read-only snapshot is compared with the one from before the run (stage2-table-check.ts).
 * - Stops at once, nothing further runs: target identity not verified, a run ledger left behind, a missing snapshot, or
 *   any unexplained database change (row counts, content, KI-125, earlier audit rows, current session).
 * - An ordinary test failure is recorded and the run goes on, only because the cleanup and the snapshot were clean.
 *   It is never retried and the run still ends as FAILED.
 * - --resume carries over an earlier PASSED file only with evidence: same branch and commit, same shared inputs, same test
 *   file (SHA-256 each), and today's database equal to the earlier run's first snapshot. Anything else runs again or stops.
 * - --unproven-first carries nothing over: every file runs, those without an earlier pass first.
 */
export interface FileRun { exit: number; output: string }
export interface Result { file: string; sha256: string; exit: number; passed: number; failed: number; skipped: number; seconds: number; ledgersLeft: number; tables: "OK" | "STOP" | "NONE"; notes: string[]; outcome: "passed" | "failed" | "unsafe"; reason?: string }
export interface RunInfo { kind: "stage2-run" | "stage3-run"; branch: string; commit: string; shared: string; tests: Record<string, string>; vitest: "real" | "stand-in"; startedAt: string; resumedFrom?: string }
export interface Deps {
  runFile: (file: string) => FileRun;
  snapshot: (name: string, auditUpTo?: string) => Snapshot | null;
  ledgersLeft: () => number;
  record: (r: Result) => void;
  now: () => number;
  /** Another test tool's output (Stage 3, Playwright): how to count, and which lines mean "stop". Default: Vitest. */
  counts?: (output: string) => { passed: number; failed: number; skipped: number };
  unsafeOutput?: (output: string) => string[];
}

const NOT_IN_RUN = /^(ki118-|ki120-|ledger-leftovers\.|e2e-baseline\.|assistant\.)/;
/** Suites that are not part of the run: owner-gated tools, and `assistant` until the Phase 9 migration is on Test. */
export const inRun = (file: string) => file.endsWith(".test.ts") && !NOT_IN_RUN.test(file);

const count = (line: string, word: string) => Number(new RegExp(`(\\d+) ${word}`).exec(line)?.[1] ?? 0);
function vitestCounts(output: string) {
  const summary = output.split("\n").filter((l) => /^\s+Tests\s/.test(l)).at(-1) ?? "";
  return { passed: count(summary, "passed"), failed: count(summary, "failed"), skipped: count(summary, "skipped") };
}
export function runFiles(files: readonly string[], hashes: Record<string, string>, before: Snapshot, deps: Deps): { results: Result[]; stopped: string | null } {
  const results: Result[] = [];
  for (const file of files) {
    const t0 = deps.now();
    const run = deps.runFile(file);
    const seconds = Math.round((deps.now() - t0) / 1000);
    const counts = (deps.counts ?? vitestCounts)(run.output);
    const r: Result = { file, sha256: hashes[file] ?? "", exit: run.exit, ...counts, seconds, ledgersLeft: deps.ledgersLeft(), tables: "NONE", notes: [], outcome: "unsafe" };
    const unsafe: string[] = [];
    if (!run.output.includes("target verified")) unsafe.push("the Test target was not verified");
    if (r.ledgersLeft !== 0) unsafe.push(`${r.ledgersLeft} run ledger(s) left: cleanup incomplete`);
    if (/CleanupStopped|\[cleanup [^\]]+\] STOPPED/.test(run.output)) unsafe.push("a cleanup stopped");
    unsafe.push(...(deps.unsafeOutput?.(run.output) ?? []));
    const after = deps.snapshot(`after-${file.replace(/\.test\.ts$/, "")}`, before.auditLog.maxId);
    if (!after) unsafe.push("the snapshot after the file failed");
    else {
      const c = compareSnapshots(before, after);
      r.tables = c.stops.length ? "STOP" : "OK";
      r.notes = c.notes;
      unsafe.push(...c.stops);
    }
    if (unsafe.length) r.reason = unsafe.join("; ");
    else if (run.exit === 0 && r.passed > 0 && r.failed === 0) r.outcome = "passed";
    else {
      r.outcome = "failed";
      r.reason = r.failed ? `${r.failed} test(s) failed` : `exit ${run.exit}, ${r.passed} passed`;
    }
    results.push(r);
    deps.record(r);
    if (r.outcome === "unsafe") return { results, stopped: `${file}: ${r.reason}` };
  }
  return { results, stopped: null };
}

/** Which earlier results stand. `problems` non-empty = the earlier run can't be used at all; nothing may be assumed. */
export function planResume(earlier: { info: RunInfo; results: readonly Result[]; before: Snapshot }, now: { info: RunInfo; before: Snapshot }): { carried: Result[]; toRun: string[]; problems: string[]; notes: string[] } {
  const problems: string[] = [];
  const a = earlier.info;
  const b = now.info;
  if (a.kind !== b.kind) problems.push(`the earlier folder is not a ${b.kind}`);
  if (a.vitest !== "real" && b.vitest === "real") problems.push("the earlier run was a rehearsal");
  if (a.branch !== b.branch) problems.push(`branch ${a.branch} → ${b.branch}`);
  if (a.commit !== b.commit) problems.push(`commit ${a.commit} → ${b.commit}`);
  if (!a.shared || a.shared !== b.shared) problems.push("shared code, schema, dependencies or test helpers changed");
  const db = compareSnapshots(earlier.before, now.before);
  problems.push(...db.stops.map((s) => `database baseline: ${s}`));
  const last = new Map(earlier.results.map((r) => [r.file, r]));
  const files = Object.keys(b.tests).sort();
  const stands = (f: string) => {
    const r = last.get(f);
    return r?.outcome === "passed" && r.exit === 0 && r.passed > 0 && r.failed === 0 && r.ledgersLeft === 0 && r.tables === "OK" && !!r.sha256 && r.sha256 === a.tests[f] && r.sha256 === b.tests[f];
  };
  return { carried: files.filter(stands).map((f) => last.get(f)!), toRun: files.filter((f) => !stands(f)), problems, notes: db.notes };
}

/** Every file, those that have not passed in the earlier run first. Order only: nothing is skipped. */
export function unprovenFirst(files: readonly string[], earlier: readonly Result[]): string[] {
  const ok = new Set(earlier.filter((r) => r.outcome === "passed").map((r) => r.file));
  return [...files.filter((f) => !ok.has(f)), ...files.filter((f) => ok.has(f))];
}

export const sha = (s: string) => createHash("sha256").update(s).digest("hex");
export const text = (f: string) => readFileSync(f, "latin1").replace(/\r\n/g, "\n"); // a checkout's line endings are not a change
export function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]));
}
/** SHA-256 of every test file, and one over everything they share (generated Prisma client: covered by schema + lockfile). */
export function hashInputs(root: string): { shared: string; tests: Record<string, string> } {
  const dir = join(root, "tests", "integration");
  const tests = Object.fromEntries(readdirSync(dir).filter(inRun).sort().map((f) => [f, sha(text(join(dir, f)))]));
  const helpers = [dir, join(root, "tests")].flatMap((d) => readdirSync(d).filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts") && !f.startsWith("stage2-")).map((f) => join(d, f)));
  const files = [...walk(join(root, "src")), ...walk(join(root, "prisma")), ...helpers, ...["package.json", "package-lock.json", "tsconfig.json", "vitest.config.ts"].map((f) => join(root, f))];
  const lines = files.map((f) => f.slice(root.length + 1).replaceAll("\\", "/")).filter((f) => !f.startsWith("src/generated/")).sort();
  return { shared: sha(lines.map((f) => `${sha(text(join(root, f)))}  ${f}`).join("\n")), tests };
}

const readJson = <T,>(f: string) => JSON.parse(readFileSync(f, "utf8")) as T;
export function readRun(dir: string): { info: RunInfo; results: Result[]; before: Snapshot } {
  return { info: readJson(join(dir, "run.json")), before: readJson(join(dir, "pre.json")), results: readFileSync(join(dir, "results.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as Result) };
}

/** What Stage 3 (tests/e2e/stage3-runner.ts, browser tests) does differently; everything else, every safety rule included, is shared. */
export interface Suite {
  kind: RunInfo["kind"];
  inputs: (root: string) => { shared: string; tests: Record<string, string> };
  order?: (files: string[]) => string[];
  run?: (file: string, at: { root: string; main: string; out: string; standIn?: string }) => FileRun;
  ledgersLeft?: (at: { root: string; out: string; standIn?: string }) => number;
  counts?: Deps["counts"];
  unsafeOutput?: Deps["unsafeOutput"];
  /** Said in the report before the first file (what is left out, and why). */
  notice?: string;
}

export function main(argv: string[], suite: Suite = { kind: "stage2-run", inputs: hashInputs }): number {
  const opt = (name: string) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : undefined);
  const resume = opt("--resume");
  const orderBy = opt("--unproven-first");
  const standIn = opt("--stand-in"); // rehearsal: a script used instead of Vitest; such a run can never be resumed for real
  const [outArg] = argv;
  if (!outArg || outArg.startsWith("--") || existsSync(outArg)) return (console.error("usage: stage2-runner.ts <new output folder> [--resume <folder>]"), 2);
  const git = (...a: string[]) => spawnSync("git", a, { encoding: "utf8" }).stdout.trim();
  const root = resolve(git("rev-parse", "--show-toplevel"));
  const main = dirname(resolve(git("rev-parse", "--path-format=absolute", "--git-common-dir"))); // holds the env files
  const out = resolve(outArg);
  mkdirSync(out, { recursive: true });
  const say = (s: string) => (console.log(s), appendFileSync(join(out, "report.txt"), `${s}\n`));
  const ledgers = standIn ? join(out, "ledgers") : join(main, "playwright", ".cache", "integration-ledgers");
  const vitest = (file: string, vars: Record<string, string>, log: string): FileRun => {
    const env: NodeJS.ProcessEnv = { ...process.env, npm_lifecycle_event: "test:integration", ...vars, ...(standIn ? { STAGE2_LEDGERS: ledgers } : {}) };
    for (const k of ["DOTENV_PATH", "DOTENV_CONFIG_PATH", "DATABASE_URL", "DIRECT_URL", "TEST_DATABASE_URL"]) delete env[k];
    const p = spawnSync(process.execPath, [standIn ? resolve(standIn) : join(root, "node_modules", "vitest", "vitest.mjs"), "run", "--root", root, `tests/integration/${file}`], { cwd: main, env, encoding: "utf8", maxBuffer: 1 << 28 });
    const output = `${p.stdout ?? ""}${p.stderr ?? ""}`.replace(/postgres(ql)?:\/\/\S+/g, "<url>");
    writeFileSync(join(out, `${log}.log`), output);
    return { exit: p.status ?? 1, output };
  };
  const deps: Deps = {
    runFile: (f) => suite.run?.(f, { root, main, out, standIn }) ?? vitest(f, {}, f.replace(/\.test\.ts$/, "")),
    counts: suite.counts,
    unsafeOutput: suite.unsafeOutput,
    snapshot: (name, upTo) => {
      const file = join(out, `${name}.json`);
      const r = vitest("e2e-baseline.test.ts", { E2E_BASELINE: "1", E2E_BASELINE_OUT: file, E2E_BASELINE_AUDIT_UPTO: upTo ?? "" }, name);
      return r.exit === 0 && r.output.includes("target verified") && existsSync(file) ? readJson<Snapshot>(file) : null;
    },
    ledgersLeft: () => suite.ledgersLeft?.({ root, out, standIn }) ?? (existsSync(ledgers) ? readdirSync(ledgers).filter((f) => f.endsWith(".json")).length : 0),
    record: (r) => {
      appendFileSync(join(out, "results.jsonl"), `${JSON.stringify(r)}\n`);
      say(`${r.outcome.toUpperCase()}\t${r.file}\t${r.passed} passed, ${r.failed} failed, ${r.skipped} skipped\t${r.seconds}s\tledgers ${r.ledgersLeft}\ttables ${r.tables}${r.reason ? `\t${r.reason}` : ""}`);
    },
    now: Date.now,
  };
  const inputs = suite.inputs(root);
  const info: RunInfo = { kind: suite.kind, branch: git("rev-parse", "--abbrev-ref", "HEAD"), commit: git("rev-parse", "HEAD"), ...inputs, vitest: standIn ? "stand-in" : "real", startedAt: new Date().toISOString(), ...(resume ? { resumedFrom: basename(resolve(resume)) } : {}) };
  writeFileSync(join(out, "run.json"), JSON.stringify(info, null, 1));
  writeFileSync(join(out, "results.jsonl"), "");
  if (deps.ledgersLeft() !== 0) return (say("STOPPED before the first file: run ledgers present"), 3);
  const earlier = resume ? readRun(resolve(resume)) : null;
  const before = deps.snapshot("pre", earlier?.before.auditLog.maxId);
  if (!before) return (say("STOPPED before the first file: the first snapshot failed or the target was not verified"), 4);
  if (suite.notice) say(suite.notice);
  let files = unprovenFirst(Object.keys(inputs.tests), orderBy ? readRun(resolve(orderBy)).results : []);
  let carried: Result[] = [];
  if (earlier) {
    const plan = planResume(earlier, { info, before });
    plan.notes.forEach((n) => say(`baseline note: ${n}`));
    if (plan.problems.length) return (plan.problems.forEach((p) => say(`RESUME REFUSED: ${p}`)), 6);
    ({ carried, toRun: files } = plan);
    carried.forEach((r) => (appendFileSync(join(out, "results.jsonl"), `${JSON.stringify(r)}\n`), say(`CARRIED\t${r.file}\t${r.passed} passed\tfrom ${info.resumedFrom}`)));
  }
  if (suite.order) files = suite.order(files);
  say(`${files.length} file(s) to run, ${carried.length} carried over`);
  const { results, stopped } = runFiles(files, inputs.tests, before, deps);
  const changed = suite.inputs(root);
  const moved = changed.shared !== inputs.shared || JSON.stringify(changed.tests) !== JSON.stringify(inputs.tests);
  const n = (o: Result["outcome"]) => results.filter((r) => r.outcome === o).length;
  say(`run ${results.length}: ${n("passed")} passed, ${n("failed")} failed, ${n("unsafe")} unsafe; carried ${carried.length}; not run ${files.length - results.length}`);
  if (moved) return (say("INVALID: code or tests changed while the run was going"), 7);
  if (stopped) return (say(`STOPPED: ${stopped}`), 5);
  return n("failed") ? (say("DONE WITH FAILURES"), 1) : (say("DONE"), 0);
}

if (process.argv[1] && basename(process.argv[1]) === "stage2-runner.ts") process.exitCode = main(process.argv.slice(2));
