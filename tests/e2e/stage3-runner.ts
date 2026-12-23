import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { main, sha, text, walk, type FileRun, type Suite } from "../integration/stage2-runner";
import { auditParts, discover } from "./ui-audit-routes";

/**
 * KI-118 Stage 3: every browser spec, ONE AT A TIME, on the Neon Test branch. OWNER APPROVAL NEEDED FOR EACH START.
 *
 *   npx tsx tests/e2e/stage3-runner.ts <new output folder> [--resume <earlier output folder>]
 *
 * The Stage 2 runner with the same safety rules: each spec goes through the Test-only launcher (scripts/e2e-test.ts), then
 * a read-only database snapshot is compared with the one from before the run, and any unexplained change, failed cleanup,
 * leftover ledger, unrestored school setting or launcher stop ends the run before the next spec. Ordinary test failures
 * are recorded, never retried. The page audit runs in parts (its own launcher run each), last.
 */
const AUDIT = "ui-audit.spec.ts";
/** Left out on purpose, and said so in the report. */
export const NOT_RUN: Record<string, string> = {
  "seeded-admin.spec.ts": "would sign in to a real Super Admin account on Test",
  "degraded.spec.ts": "needs its own server without a database; run separately",
};
/** The specs that touch shared settings or write as an anonymous visitor go first: a problem shows early. */
const FIRST = ["phase7.spec.ts", "enquiries.spec.ts"];

export interface Unit { id: string; spec: string; args: string[] }
export function units(root: string): Unit[] {
  const specs = readdirSync(join(root, "tests", "e2e")).filter((f) => f.endsWith(".spec.ts") && !(f in NOT_RUN)).sort();
  const rest = specs.filter((s) => !FIRST.includes(s) && s !== AUDIT);
  const path = (s: string) => `tests/e2e/${s}`;
  return [
    ...[...FIRST, ...rest].map((spec) => ({ id: spec, spec, args: [path(spec)] })),
    ...auditParts(discover(join(root, "src", "app"), "erp")).map((grep, i) => ({ id: `${AUDIT}-part${i + 1}`, spec: AUDIT, args: [path(AUDIT), "--grep", grep] })),
  ];
}

/** Playwright's last summary block ("3 failed", "2 did not run", "6 skipped", "12 passed (3.2m)"). */
export function playwrightCounts(output: string): { passed: number; failed: number; skipped: number } {
  const plain = output.replace(/\u001b\[[0-9;]*m/g, "");
  const n = (word: string) => Number([...plain.matchAll(new RegExp(`^ {2}(\\d+) ${word}\\b`, "gm"))].at(-1)?.[1] ?? 0);
  return { passed: n("passed"), failed: n("failed") + n("flaky") + n("did not run") + n("interrupted"), skipped: n("skipped") };
}

/** Lines of the launcher, setup, teardown or a spec's own cleanup that mean the database may not be as it was. */
export function unsafeOutput(output: string): string[] {
  const signs: [RegExp, string][] = [
    [/cleanup not done|cleanup stopped|cleanup left|nothing deleted|run ledger refused/, "a cleanup did not complete"],
    [/phase 7 settings not restored|settings changed since the run|settings snapshot unreadable/, "school settings were not restored"],
    [/teardown by the launcher FAILED/, "the launcher's teardown failed"],
    [/\[e2e:test\] (STOPPED|REFUSED|ERROR):/, "the launcher stopped"],
    [/an earlier run's ledger was found/, "an earlier run's ledger was still there"],
  ];
  return signs.filter(([re]) => re.test(output)).map(([, why]) => why);
}

/** Files a clean run never leaves in playwright/.cache. */
export const leftovers = (names: readonly string[]) => names.filter((f) => /^e2e-run-ledger.*\.json$|^phase7-settings\.json$|^e2e-credentials\.json$/.test(f));

export function inputs(root: string): { shared: string; tests: Record<string, string> } {
  const dir = join(root, "tests", "e2e");
  const shared = [
    ...walk(join(root, "src")), ...walk(join(root, "prisma")), ...(existsSync(join(root, "public")) ? walk(join(root, "public")) : []),
    ...readdirSync(dir).filter((f) => f.endsWith(".ts") && !f.endsWith(".spec.ts") && f !== "stage3-runner.ts").map((f) => join(dir, f)),
    ...["scripts/e2e-test.ts", "playwright.config.ts", "next.config.ts", "package.json", "package-lock.json", "tsconfig.json"].map((f) => join(root, f)),
  ];
  const lines = shared.filter((f) => existsSync(f)).map((f) => f.slice(root.length + 1).replaceAll("\\", "/")).filter((f) => !f.startsWith("src/generated/")).sort();
  return {
    shared: sha(lines.map((f) => `${sha(text(join(root, f)))}  ${f}`).join("\n")),
    tests: Object.fromEntries(units(root).map((u) => [u.id, sha(`${u.args.join(" ")}\n${text(join(dir, u.spec))}`)])),
  };
}

function run(id: string, at: { root: string; main: string; out: string; standIn?: string }): FileRun {
  const unit = units(at.root).find((u) => u.id === id);
  if (!unit) throw new Error(`unknown unit ${id}`);
  const env = { ...process.env };
  for (const k of ["DOTENV_PATH", "DOTENV_CONFIG_PATH", "DATABASE_URL", "DIRECT_URL", "TEST_DATABASE_URL"]) delete env[k];
  if (at.standIn) env.STAGE3_CACHE = join(at.out, "cache");
  const report = join(at.root, "ui-audit", "report.json");
  if (!at.standIn) rmSync(report, { force: true });
  const args = at.standIn ? [resolve(at.standIn), "run", id] : [join(at.root, "node_modules", "tsx", "dist", "cli.mjs"), "scripts/e2e-test.ts", "--env-from", at.main, ...unit.args];
  const p = spawnSync(process.execPath, args, { cwd: at.root, env, encoding: "utf8", maxBuffer: 1 << 28 });
  const output = `${p.stdout ?? ""}${p.stderr ?? ""}`.replace(/postgres(ql)?:\/\/\S+/g, "<url>");
  writeFileSync(join(at.out, `${id}.log`), output);
  if (!at.standIn && existsSync(report)) copyFileSync(report, join(at.out, `${id}-findings.json`));
  return { exit: p.status ?? 1, output };
}

export const STAGE3: Suite = {
  kind: "stage3-run",
  inputs,
  order: (files) => {
    const at = (f: string) => ORDER().indexOf(f);
    return [...files].sort((a, b) => at(a) - at(b));
  },
  run,
  ledgersLeft: ({ root, out, standIn }) => {
    const dir = standIn ? join(out, "cache") : join(root, "playwright", ".cache");
    return existsSync(dir) ? leftovers(readdirSync(dir)).length : 0;
  },
  counts: playwrightCounts,
  unsafeOutput,
  notice: Object.entries(NOT_RUN).map(([f, why]) => `NOT IN THIS RUN\t${f}\t${why}`).join("\n"),
};
const ORDER = () => units(process.cwd()).map((u) => u.id);

if (process.argv[1] && basename(process.argv[1]) === "stage3-runner.ts") process.exitCode = main(process.argv.slice(2), STAGE3);
