import { assertShellClean, BRANCH_ID, ENDPOINT_ID, resolveRunTarget, TargetGuardError, type RunTargetSpec, type SeedTarget } from "../../src/lib/db-target-guard";
import { passwordProblem } from "../../src/lib/auth/password";

/**
 * Which database the first-time Production commands may touch (docs/VERCEL_DEPLOYMENT.md): only the one named in
 * `.env.golive`. Development (SEED_TARGET_*, FORBIDDEN_*) and Test (TEST_TARGET_*) must be listed there so each can be
 * refused by name. Messages never show values.
 */
type Env = Record<string, string | undefined>;

export const PROD_SEED: RunTargetSpec = { label: "the Production setup", urlVar: "PROD_DATABASE_URL", branchVar: "PROD_TARGET_BRANCH_ID", endpointVar: "PROD_TARGET_ENDPOINT_ID", refuseDevelopment: true };
export const PROD_MIGRATE: RunTargetSpec = { ...PROD_SEED, label: "the Production migrations", urlVar: "PROD_DIRECT_URL" };

export const CONFIRM_FLAG = "--confirm-production";

const SHELL_VARS = [/^PROD_/, /^(SEED|TEST)_TARGET_/, /^FORBIDDEN_/];

/** Call with the environment captured BEFORE `.env.golive` is read: a shell value could redirect the run. */
export function assertProductionShellClean(shell: Env): void {
  assertShellClean(shell);
  const set = Object.keys(shell).filter((k) => shell[k] && SHELL_VARS.some((r) => r.test(k)));
  if (set.length) throw new TargetGuardError(`Refusing to run: ${set.join(", ")} set in the shell. Open a new terminal; the Production commands read only .env.golive.`);
}

export function resolveProductionTarget(env: Env, spec: RunTargetSpec): SeedTarget {
  const testBranch = (env.TEST_TARGET_BRANCH_ID ?? "").trim();
  const testEndpoint = (env.TEST_TARGET_ENDPOINT_ID ?? "").trim();
  if (!BRANCH_ID.test(testBranch) || !ENDPOINT_ID.test(testEndpoint)) {
    throw new TargetGuardError("Refusing to run — TEST_TARGET_BRANCH_ID / TEST_TARGET_ENDPOINT_ID (Test) must be set in .env.golive so Test can be refused. Nothing was written.");
  }
  const target = resolveRunTarget(env, spec);
  if (target.branchId === testBranch || target.endpointId === testEndpoint) throw new TargetGuardError("Refusing to run — the Production target is the TEST database. Nothing was written.");
  const pooled = new URL(env[spec.urlVar]!).hostname.split(".")[0].endsWith("-pooler");
  if (spec.urlVar === "PROD_DIRECT_URL" && pooled) throw new TargetGuardError("Refusing to run — PROD_DIRECT_URL must be the direct address (without -pooler). Nothing was written.");
  if (spec.urlVar === "PROD_DATABASE_URL" && !pooled) throw new TargetGuardError("Refusing to run — PROD_DATABASE_URL must be the pooled address (-pooler). Nothing was written.");
  return target;
}

/** The first Super Admin, checked before any connection; the password is never printed. */
export function readProductionAdmin(env: Env): { username: string; password: string } {
  const username = (env.PROD_ADMIN_USERNAME ?? "").trim().toLowerCase();
  const password = env.PROD_ADMIN_PASSWORD ?? "";
  if (!username || !password) throw new TargetGuardError("Refusing to run — PROD_ADMIN_USERNAME and PROD_ADMIN_PASSWORD must be set in .env.golive. Nothing was written.");
  const problem = passwordProblem(password, username);
  if (problem) throw new TargetGuardError(`Refusing to run — PROD_ADMIN_PASSWORD: ${problem} Nothing was written.`);
  return { username, password };
}
