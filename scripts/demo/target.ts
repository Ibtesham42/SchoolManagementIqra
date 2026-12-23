import { assertShellClean, BRANCH_ID, ENDPOINT_ID, resolveRunTarget, TargetGuardError, type RunTargetSpec, type SeedTarget } from "../../src/lib/db-target-guard";
import { passwordProblem } from "../../src/lib/auth/password";

/**
 * Which database the demo commands may touch (ADR-062, docs/VERCEL_DEPLOYMENT.md): only the one named in `.env.demo`.
 * Development, Test and Production must all be listed there so each can be refused by name. Messages never show values.
 */
type Env = Record<string, string | undefined>;

export const DEMO_LOAD: RunTargetSpec = { label: "the demo loader", urlVar: "DEMO_DATABASE_URL", branchVar: "DEMO_TARGET_BRANCH_ID", endpointVar: "DEMO_TARGET_ENDPOINT_ID", refuseDevelopment: true };
export const DEMO_MIGRATE: RunTargetSpec = { ...DEMO_LOAD, label: "the demo migrations", urlVar: "DEMO_DIRECT_URL" };

const SHELL_VARS = [/^DEMO_/, /^(SEED|TEST)_TARGET_/, /^FORBIDDEN_/];

/** Call with the environment captured BEFORE `.env.demo` is read: a shell value would silently win over the file. */
export function assertDemoShellClean(shell: Env): void {
  assertShellClean(shell);
  const set = Object.keys(shell).filter((k) => shell[k] && SHELL_VARS.some((r) => r.test(k)));
  if (set.length) throw new TargetGuardError(`Refusing to run: ${set.join(", ")} set in the shell. Open a new terminal; the demo commands read only .env.demo.`);
}

export function resolveDemoTarget(env: Env, spec: RunTargetSpec): SeedTarget {
  const testBranch = (env.TEST_TARGET_BRANCH_ID ?? "").trim();
  const testEndpoint = (env.TEST_TARGET_ENDPOINT_ID ?? "").trim();
  if (!BRANCH_ID.test(testBranch) || !ENDPOINT_ID.test(testEndpoint)) {
    throw new TargetGuardError("Refusing to run — TEST_TARGET_BRANCH_ID / TEST_TARGET_ENDPOINT_ID (Test) must be set in .env.demo so Test can be refused. Nothing was written.");
  }
  const target = resolveRunTarget(env, spec);
  if (target.branchId === testBranch || target.endpointId === testEndpoint) throw new TargetGuardError("Refusing to run — the demo target is the TEST database. Nothing was written.");
  return target;
}

export const DEMO_LOGINS = {
  admin: "demo.admin",
  principal: "demo.principal",
  accountant: "demo.accountant",
  teacher: "demo.teacher",
  parent: "demo.parent",
  student: "demo.student",
} as const;
export type DemoLogin = keyof typeof DEMO_LOGINS;

/** The owner's own passwords, one per login; checked before any connection and never printed. */
export function readDemoPasswords(env: Env): Record<DemoLogin, string> {
  const problems: string[] = [];
  const out = {} as Record<DemoLogin, string>;
  for (const login of Object.keys(DEMO_LOGINS) as DemoLogin[]) {
    const name = `DEMO_PASSWORD_${login.toUpperCase()}`;
    const value = env[name] ?? "";
    const problem = value ? passwordProblem(value, DEMO_LOGINS[login]) : "is not set.";
    if (problem) problems.push(`${name}: ${problem}`);
    out[login] = value;
  }
  if (!problems.length && new Set(Object.values(out)).size !== Object.keys(out).length) problems.push("DEMO_PASSWORD_*: use a different password for each login");
  if (problems.length) throw new TargetGuardError(`Refusing to run — ${problems.join("; ")}. Nothing was written.`);
  return out;
}
