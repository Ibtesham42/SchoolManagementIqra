/**
 * Demo database commands (docs/VERCEL_DEPLOYMENT.md). They read ONLY `.env.demo` and touch ONLY the database named there;
 * Development, Test and Production are refused by name, then by asking the server who it is.
 *
 *   npm run demo:check     read-only: is this the demo database, and is it empty?
 *   npm run demo:migrate   apply the reviewed migrations to it
 *   npm run demo:load      fill it with made-up data (an empty database only)
 */
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { config } from "dotenv";
import pg from "pg";
import { assertRunIdentity, IDENTITY_SQL, type DbIdentity } from "../src/lib/db-target-guard";
import { assertDemoShellClean, DEMO_LOAD, DEMO_LOGINS, DEMO_MIGRATE, readDemoPasswords, resolveDemoTarget } from "./demo/target";

const shellEnv = { ...process.env };
const FILE = resolve(process.cwd(), ".env.demo");
const sanitize = (m: string) => m.replace(/postgres(ql)?:\/\/[^\s]+/g, "<url>").replace(/npg_[A-Za-z0-9]+/g, "***");

async function serverIdentity(url: string): Promise<DbIdentity> {
  const c = new pg.Client({ connectionString: url, connectionTimeoutMillis: 20_000 });
  await c.connect();
  try {
    await c.query("SET default_transaction_read_only = on");
    return (await c.query<DbIdentity>(IDENTITY_SQL)).rows[0];
  } finally {
    await c.end();
  }
}

async function main(command: string | undefined) {
  if (command !== "check" && command !== "migrate" && command !== "load") throw new Error("Use: npm run demo:check, demo:migrate or demo:load");
  assertDemoShellClean(shellEnv);
  if (!existsSync(FILE)) throw new Error(".env.demo not found (see docs/VERCEL_DEPLOYMENT.md). Nothing was written.");
  config({ path: FILE, quiet: true, override: true });
  const env = process.env;

  const spec = command === "migrate" ? DEMO_MIGRATE : DEMO_LOAD;
  const target = resolveDemoTarget(env, spec);
  const passwords = command === "load" ? readDemoPasswords(env) : null;
  const url = env[spec.urlVar]!;
  assertRunIdentity(await serverIdentity(url), target, spec);
  console.log("✓ this is the demo database (not Development, Test or Production)");

  if (command === "migrate") {
    // DIRECT_URL is set for this one child process only; it wins over anything prisma.config.ts reads from a file.
    const r = spawnSync(process.execPath, [resolve("node_modules/prisma/build/index.js"), "migrate", "deploy"], { stdio: "inherit", env: { ...env, DIRECT_URL: url, DOTENV_CONFIG_PATH: FILE } });
    if (r.status !== 0) throw new Error("The migrations did not finish.");
    return;
  }

  env.DATABASE_URL = url;
  env.EMAIL_PROVIDER = "log"; // loading the demo never sends anything
  const { getEnv } = await import("../src/lib/env");
  getEnv(); // the same keys as the deployment, checked before the first write
  const { existingData, loadDemo } = await import("./demo/load");
  const { prisma } = await import("../src/lib/db");
  try {
    if (!passwords) {
      const found = await existingData();
      console.log(found.length ? `• it already has ${found.join(", ")}` : "✓ it is empty and ready to load");
      return;
    }
    const { queryIdentity } = await import("../prisma/seed-core");
    const totals = await loadDemo({ passwords, verifyIdentity: async (tx) => assertRunIdentity(await queryIdentity(tx), target, spec), log: (l) => console.log(l) });
    console.log(`Demo ready: ${JSON.stringify(totals)}`);
    console.log(`Logins: ${Object.values(DEMO_LOGINS).join(", ")} (your passwords from .env.demo)`);
  } finally {
    await prisma.$disconnect();
  }
}

main(process.argv[2]).catch((e: unknown) => {
  console.error(`✗ ${sanitize(e instanceof Error ? e.message : String(e))}`);
  process.exitCode = 1;
});
