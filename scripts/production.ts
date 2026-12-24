/**
 * First-time Production database commands (docs/VERCEL_DEPLOYMENT.md). They read ONLY `.env.golive` and touch ONLY the
 * database named there; Development and Test are refused by name, then by asking the server who it is.
 *
 *   npm run prod:check                              read-only: is this Production, and what is in it?
 *   npm run prod:migrate -- --confirm-production    apply the reviewed migrations   (owner approval)
 *   npm run prod:seed -- --confirm-production       roles, permissions, placeholder settings, first Super Admin (owner approval)
 *
 * Nothing here deletes or resets anything. The seed never changes an existing user or password.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { config } from "dotenv";
import pg from "pg";
import { assertRunIdentity, IDENTITY_SQL, type DbIdentity } from "../src/lib/db-target-guard";
import { assertProductionShellClean, CONFIRM_FLAG, PROD_MIGRATE, PROD_SEED, readProductionAdmin, resolveProductionTarget } from "./production/target";

const shellEnv = { ...process.env };
const FILE = resolve(process.cwd(), ".env.golive");
const sanitize = (m: string) => m.replace(/postgres(ql)?:\/\/[^\s]+/g, "<url>").replace(/npg_[A-Za-z0-9]+/g, "***");

interface Facts {
  identity: DbIdentity;
  tables: number;
  applied: number;
  unfinished: number;
  users: number;
}

/** One read-only session: who the server is, and how far it has been set up. */
async function inspect(url: string): Promise<Facts> {
  const c = new pg.Client({ connectionString: url, connectionTimeoutMillis: 20_000 });
  await c.connect();
  try {
    await c.query("BEGIN READ ONLY");
    const identity = (await c.query<DbIdentity>(IDENTITY_SQL)).rows[0];
    const count = async (sql: string) => (await c.query<{ n: number }>(sql)).rows[0].n;
    const exists = async (table: string) => (await c.query<{ ok: boolean }>("SELECT to_regclass($1) IS NOT NULL AS ok", [`public.${table}`])).rows[0].ok;
    const tables = await count("SELECT count(*)::int AS n FROM pg_tables WHERE schemaname = 'public'");
    const history = await exists("_prisma_migrations");
    const applied = history ? await count(`SELECT count(*)::int AS n FROM "_prisma_migrations" WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL`) : 0;
    const unfinished = history ? await count(`SELECT count(*)::int AS n FROM "_prisma_migrations" WHERE finished_at IS NULL AND rolled_back_at IS NULL`) : 0;
    const users = (await exists("user")) ? await count(`SELECT count(*)::int AS n FROM "user"`) : 0;
    await c.query("ROLLBACK");
    return { identity, tables, applied, unfinished, users };
  } finally {
    await c.end();
  }
}

async function main(command: string | undefined, flags: string[]) {
  if (command !== "check" && command !== "migrate" && command !== "seed") throw new Error("Use: npm run prod:check, prod:migrate or prod:seed");
  if (command !== "check" && !flags.includes(CONFIRM_FLAG)) throw new Error(`This writes to PRODUCTION. Add ${CONFIRM_FLAG} to run it. Nothing was written.`);
  assertProductionShellClean(shellEnv);
  if (!existsSync(FILE)) throw new Error(".env.golive not found (see docs/VERCEL_DEPLOYMENT.md). Nothing was written.");
  config({ path: FILE, quiet: true, override: true });
  const env = process.env;

  const spec = command === "migrate" ? PROD_MIGRATE : PROD_SEED;
  const target = resolveProductionTarget(env, spec);
  const admin = command === "seed" ? readProductionAdmin(env) : null;
  const url = env[spec.urlVar]!;
  const facts = await inspect(url);
  assertRunIdentity(facts.identity, target, spec);
  const inFolder = readdirSync(resolve("prisma/migrations"), { withFileTypes: true }).filter((d) => d.isDirectory()).length;
  console.log("✓ this is the Production database (not Development or Test)");
  console.log(`• tables ${facts.tables}, migrations applied ${facts.applied} of ${inFolder}, users ${facts.users}`);
  if (command === "check") return;

  if (facts.unfinished) throw new Error("A migration is recorded as unfinished. Stop and review it first. Nothing was written.");
  if (command === "migrate") {
    if (facts.tables && !facts.applied) throw new Error("The database has tables but no migration history. Stop and review it first. Nothing was written.");
    // DIRECT_URL is set for this one child process only; it wins over anything prisma.config.ts reads from a file.
    const r = spawnSync(process.execPath, [resolve("node_modules/prisma/build/index.js"), "migrate", "deploy"], { stdio: "inherit", env: { ...env, DIRECT_URL: url, DOTENV_CONFIG_PATH: FILE } });
    if (r.status !== 0) throw new Error("The migrations did not finish.");
    return;
  }

  if (facts.applied !== inFolder) throw new Error("Not every migration is applied. Run prod:migrate first. Nothing was written.");
  env.DATABASE_URL = url;
  const { hashPassword } = await import("../src/lib/auth/password");
  const { planSeed, queryIdentity, seedInTransaction } = await import("../prisma/seed-core");
  const { prisma } = await import("../src/lib/db");
  try {
    const superAdmin = { username: admin!.username, passwordHash: await hashPassword(admin!.password) }; // CPU work before the transaction
    const r = await prisma.$transaction(
      (tx) => seedInTransaction(tx, { plan: planSeed(), superAdmin, verifyIdentity: async (t) => assertRunIdentity(await queryIdentity(t), target, spec) }),
      { timeout: 60_000, maxWait: 15_000 },
    );
    console.log(`✓ committed: permissions +${r.stats.permissionsCreated}, roles +${r.stats.rolesCreated.length}, grants +${r.stats.grantsCreated}, settings ${r.stats.settingsCreated ? "created" : "kept"}`);
    if (r.superAdmin.action === "create") console.log("✓ first Super Admin created (password change required on first sign-in)");
    else if (r.superAdmin.action === "skip") console.log(`• Super Admin: ${r.superAdmin.reason}`);
  } finally {
    await prisma.$disconnect();
  }
}

main(process.argv[2], process.argv.slice(3)).catch((e: unknown) => {
  console.error(`✗ ${sanitize(e instanceof Error ? e.message : String(e))}`);
  process.exitCode = 1;
});
