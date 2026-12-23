import { ENDPOINT_ID, endpointOfUrl, parseIdList, urlRedirectProblems } from "@/lib/db-target-guard";

/**
 * Start-up rules for a Vercel deployment (ADR-062, docs/VERCEL_DEPLOYMENT.md). `DEPLOY_PLATFORM` / `DEPLOY_ENV` are fixed at
 * build time by next.config.ts, so they can't be missing or changed at run time. Off Vercel nothing here applies.
 *
 * The point: a Preview (demo) can only ever run against the database named for it, never against Production, and a
 * deployment never carries the migration connection string or test / seed settings. Names only in messages.
 */
export interface DeployTarget {
  platform: string;
  env: string;
}

export const currentDeployTarget = (): DeployTarget => ({ platform: process.env.DEPLOY_PLATFORM ?? "", env: process.env.DEPLOY_ENV ?? "" });

const NEVER_DEPLOYED = /^(TEST|E2E|SEED|DRILL)_/;

export function deploymentProblems(env: Record<string, string | undefined>, target: DeployTarget): string[] {
  if (target.platform !== "vercel") return [];
  const problems: string[] = [];
  const get = (k: string) => (env[k] ?? "").trim();

  if (target.env !== "preview" && target.env !== "production") problems.push("DEPLOY_ENV: only Preview and Production deployments may run");

  const expected = get("APP_DATABASE_ENDPOINT_ID");
  const forbidden = parseIdList(env.FORBIDDEN_ENDPOINT_IDS);
  if (!ENDPOINT_ID.test(expected)) problems.push("APP_DATABASE_ENDPOINT_ID: must name this deployment's Neon endpoint (ep-…)");
  if (target.env !== "production" && !forbidden.length) problems.push("FORBIDDEN_ENDPOINT_IDS: must list the Production endpoint(s)");
  if (forbidden.some((id) => !ENDPOINT_ID.test(id))) problems.push("FORBIDDEN_ENDPOINT_IDS: contains a value that is not an endpoint id");
  if (expected && forbidden.includes(expected)) problems.push("APP_DATABASE_ENDPOINT_ID: is listed in FORBIDDEN_ENDPOINT_IDS");
  try {
    const url = new URL(get("DATABASE_URL"));
    const endpoint = endpointOfUrl(url);
    if (forbidden.includes(endpoint)) problems.push("DATABASE_URL: points to a forbidden (Production) endpoint");
    if (endpoint !== expected) problems.push("DATABASE_URL: is not the endpoint in APP_DATABASE_ENDPOINT_ID");
    if (!url.hostname.split(".")[0].endsWith("-pooler")) problems.push("DATABASE_URL: must be the pooled address (-pooler)");
    problems.push(...urlRedirectProblems(url, "DATABASE_URL", expected));
  } catch {
    problems.push("DATABASE_URL: is not a valid URL");
  }

  // Migrations never run from Vercel: DIRECT_URL is a placeholder there (the Prisma CLI only needs it to exist).
  if (/\.neon\.(tech|build)\b/i.test(get("DIRECT_URL"))) problems.push("DIRECT_URL: must be the documented placeholder, not a real database");
  if (get("PRIVATE_STORAGE_DRIVER") !== "vercel-blob") problems.push("PRIVATE_STORAGE_DRIVER: must be vercel-blob (Vercel has no permanent disk)");
  if (Buffer.from(get("NEXT_SERVER_ACTIONS_ENCRYPTION_KEY"), "base64").length !== 32) problems.push("NEXT_SERVER_ACTIONS_ENCRYPTION_KEY: must be 32 bytes, base64-encoded");
  for (const [name, value] of Object.entries(env)) {
    if (NEVER_DEPLOYED.test(name) && value?.trim()) problems.push(`${name}: must not be set on a deployment`);
  }
  return problems;
}
