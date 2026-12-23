/**
 * `npm run test:e2e:test` — the Playwright suite against a production build whose database is the Neon TEST branch.
 *
 * Safety (fail closed; nothing is built, started or written until every check passes):
 *   1. No database URL / dotenv path / e2e target may come from the shell (a stale shell value could redirect the run).
 *   2. From `.env` alone, before connecting (lib/db-target-guard, E2E_TEST_TARGET): TEST_DATABASE_URL's host must be
 *      the endpoint allow-listed in TEST_TARGET_ENDPOINT_ID; TEST_TARGET_* must not be development (SEED_TARGET_*) or
 *      production (FORBIDDEN_*), and both must be configured so they can be refused.
 *   3. Live, in a READ ONLY transaction: the server's own neon.branch_id / neon.endpoint_id must equal TEST_TARGET_*;
 *      every migration in prisma/migrations must already be applied and the seeded roles must exist. This script never
 *      migrates, seeds, resets or deletes — if Test is behind, it stops and says what the owner has to approve.
 *   4. Port 3123 must be free (never test some other server, e.g. a dev server on the development database).
 *   5. The build and the server get DATABASE_URL = DIRECT_URL = the verified Test URL (process values beat .env),
 *      email `log`, AI `none`, a fresh temporary private-storage folder (removed afterwards).
 *   6. Playwright runs with E2E_TEST_BRANCH_ONLY=1, so global-setup / global-teardown repeat the Test-only check
 *      before they write. They create and remove only `e2e-*` users, `E2E-*` families and the e2e clients'
 *      rate-limit buckets.
 *      Always off, whatever .env says (KI-140): the daily clean-up job, the seeded-admin sign-in, the degraded suite.
 *   7. All output passes through a redactor: postgres URLs and every secret-looking .env value become [redacted].
 *
 * Exit codes: 0 all passed · 1 tests failed · 2 refused (target / shell / Test not ready) · 3 build failed ·
 * 4 server did not start · 5 time limit exceeded · 130 interrupted.
 * Usage: npm run test:e2e:test [-- <extra Playwright args, e.g. tests/e2e/phase1.spec.ts --grep login>]
 *
 * `--env-from <dir>` (7A-M6, for a git worktree, which has no .env of its own): read `<dir>/.env` (read only) instead
 * of `./.env`; everything else — build, server, Playwright, caches — stays in the current folder. Every check above
 * still applies to that file. The values it holds are passed to the build and to Playwright explicitly (Next and
 * global-setup would otherwise look for ./.env), minus TEST_DATABASE_URL / RESEND_API_KEY for the build; shell values win
 * over the file, as with Next's own .env loading (review N-1). Refused when the current folder has a .env too (N-2).
 */
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { cpSync, createWriteStream, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, type WriteStream } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { parse } from "dotenv";
import pg from "pg";
import { assertRunIdentity, E2E_TEST_TARGET, IDENTITY_SQL, resolveRunTarget, SHELL_OVERRIDE_VARS, TargetGuardError } from "../src/lib/db-target-guard";
import { playwrightEnv, TEARDOWN_KEYS } from "../tests/e2e/launcher-env";

const ROOT = process.cwd();
/** `--env-from <dir>`: where .env is read (default: ROOT). Taken out of the Playwright arguments. */
const ENV_FROM = (() => {
  const i = process.argv.indexOf("--env-from");
  if (i < 0) return null;
  const dir = process.argv[i + 1] ?? "";
  process.argv.splice(i, 2);
  return dir;
})();
const HOST = "127.0.0.1";
const PORT = 3123;
const BASE = `http://${HOST}:${PORT}`;
const PROJECTS = ["desktop-chrome", "pixel-7", "iphone-14"] as const;
const TIMEOUT = { connectMs: 20_000, buildMs: 20 * 60_000, serverStartMs: 2 * 60_000, playwrightMs: 60 * 60_000 };
const REQUIRED_ROLES = ["SUPER_ADMIN", "TEACHER", "PARENT"];
/**
 * Shell variables that would redirect the run, change the e2e setup's target / allow-lists (global-setup merges the
 * shell over .env), or the key used to find the e2e rate-limit buckets (review I2).
 */
const SHELL_FORBIDDEN = [
  ...SHELL_OVERRIDE_VARS,
  "E2E_DATABASE_URL", "E2E_BASE_URL", "E2E_TARGET_BRANCH_ID", "E2E_TARGET_ENDPOINT_ID", "E2E_TEST_BRANCH_ONLY", "E2E_TEST_TIMEOUT_MS", "E2E_DEGRADED_BASE_URL",
  "TEST_TARGET_BRANCH_ID", "TEST_TARGET_ENDPOINT_ID", "SEED_TARGET_BRANCH_ID", "SEED_TARGET_ENDPOINT_ID", "FORBIDDEN_BRANCH_IDS", "FORBIDDEN_ENDPOINT_IDS", "SESSION_SECRET",
  // KI-140: never on here (launcher-env.ts forces them off; asking for them in the shell is refused outright).
  "E2E_RUN_DAILY_ALERTS", "E2E_SEED_ADMIN_USERNAME", "E2E_SEED_ADMIN_PASSWORD", "E2E_CRON_SECRET",
];
const CREDENTIALS_FILE = join(ROOT, "playwright", ".cache", "e2e-credentials.json");
/** Temporary private-storage folder of this run (removed on every exit path, including Ctrl+C — review L4). */
let storageDirOfRun: string | null = null;
/** Set while Playwright runs: an interruption then still runs the teardown (KI-140). */
let playwrightOn: { testUrl: string; fileEnv: Record<string, string> } | null = null;

class Stop extends Error {
  constructor(message: string, readonly code: number) {
    super(message);
  }
}

const log = (m: string) => console.log(`[e2e:test] ${m}`);
/** Replaced by the full redactor once .env is read. */
let redactAll = (s: string) => s.replace(/postgres(?:ql)?:\/\/[^\s"'`]+/gi, "[redacted-db-url]");

// ───────────────────────── redaction ─────────────────────────

function makeRedactor(fileEnv: Record<string, string>): (s: string) => string {
  const secrets = Object.entries(fileEnv)
    .filter(([k, v]) => /URL|SECRET|KEY|PASSWORD|PASS|TOKEN|DSN/i.test(k) && v.length >= 8)
    .map(([, v]) => v)
    .sort((a, b) => b.length - a.length);
  return (s) => {
    let out = s.replace(/postgres(?:ql)?:\/\/[^\s"'`]+/gi, "[redacted-db-url]");
    for (const v of secrets) out = out.split(v).join("[redacted]");
    return out;
  };
}

/** Line-buffered, redacted copy of a stream to the terminal and/or a log file. */
function pipeRedacted(stream: NodeJS.ReadableStream | null, redact: (s: string) => string, sinks: { term?: NodeJS.WriteStream; file?: WriteStream }) {
  if (!stream) return;
  let buf = "";
  const emit = (text: string) => {
    const clean = redact(text);
    sinks.term?.write(clean);
    sinks.file?.write(clean);
  };
  stream.on("data", (d: Buffer) => {
    buf += d.toString("utf8");
    const cut = buf.lastIndexOf("\n");
    if (cut >= 0) {
      emit(buf.slice(0, cut + 1));
      buf = buf.slice(cut + 1);
    }
  });
  stream.on("end", () => buf && emit(buf));
}

// ───────────────────────── processes ─────────────────────────

const children = new Set<ChildProcess>();

function killTree(child: ChildProcess) {
  if (child.exitCode !== null || child.pid === undefined) return;
  if (process.platform === "win32") spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" });
  else {
    child.kill("SIGTERM");
    // Review L4: escalate if it ignores SIGTERM (unref: never keeps the launcher alive).
    setTimeout(() => child.exitCode === null && child.kill("SIGKILL"), 5_000).unref();
  }
}

function removeRunFiles() {
  if (storageDirOfRun) rmSync(storageDirOfRun, { recursive: true, force: true, maxRetries: 3, retryDelay: 500 });
  storageDirOfRun = null;
}

/**
 * Review L4: Playwright was killed (time limit), so its global-teardown never ran. Run the same teardown here — it
 * repeats the Test-only target check (E2E_TEST_BRANCH_ONLY) before deleting the e2e accounts and families.
 */
async function teardownAfterKill(testUrl: string, fileEnv: Record<string, string>) {
  // With --env-from there is no ./.env for the teardown to read the target allow-list from: hand it over (KI-140).
  for (const k of TEARDOWN_KEYS) if (fileEnv[k]) process.env[k] = fileEnv[k];
  process.env.E2E_DATABASE_URL = testUrl;
  process.env.E2E_TEST_BRANCH_ONLY = "1";
  // The teardown runs in this process: its own console output goes through the redactor too (re-check Info).
  const original = { log: console.log, error: console.error };
  const redacted = (write: (...a: unknown[]) => void) => (...a: unknown[]) => write(...a.map((x) => (typeof x === "string" ? redactAll(x) : x)));
  console.log = redacted(original.log);
  console.error = redacted(original.error);
  try {
    const { default: teardown } = await import("../tests/e2e/global-teardown");
    await teardown();
    log("this run's e2e rows removed (teardown by the launcher).");
  } catch (e) {
    rmSync(CREDENTIALS_FILE, { force: true });
    log(`teardown by the launcher FAILED (${e instanceof Error ? redactAll(e.message) : "unknown"}) — this run's rows may remain on Test; its ledger is kept in playwright/.cache for review.`);
  } finally {
    console.log = original.log;
    console.error = original.error;
    delete process.env.E2E_DATABASE_URL;
    delete process.env.E2E_TEST_BRANCH_ONLY;
  }
}

/** Runs node <script> with a time limit; output redacted. Resolves the exit code, or 'timeout'. */
function runNode(label: string, args: string[], env: NodeJS.ProcessEnv, timeoutMs: number, redact: (s: string) => string): Promise<number | "timeout"> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, args, { cwd: ROOT, env, stdio: ["ignore", "pipe", "pipe"] });
    children.add(child);
    pipeRedacted(child.stdout, redact, { term: process.stdout });
    pipeRedacted(child.stderr, redact, { term: process.stderr });
    const timer = setTimeout(() => {
      log(`${label} exceeded ${Math.round(timeoutMs / 60_000)} min — stopping it.`);
      killTree(child);
      resolve("timeout");
    }, timeoutMs);
    child.on("exit", (code) => {
      clearTimeout(timer);
      children.delete(child);
      resolve(code ?? 1);
    });
  });
}

function portIsFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const srv = createServer();
    srv.once("error", () => resolve(false));
    srv.listen(port, HOST, () => srv.close(() => resolve(true)));
  });
}

// ───────────────────────── checks ─────────────────────────

function loadEnvFile(): Record<string, string> {
  const fromShell = SHELL_FORBIDDEN.filter((k) => (process.env[k] ?? "") !== "");
  if (fromShell.length) {
    throw new Stop(`Refusing to run — ${fromShell.join(", ")} set in the shell. This command reads the target only from .env; open a new terminal (or Remove-Item Env:<name>) and run it again. Nothing was started.`, 2);
  }
  if (ENV_FROM !== null && (!isAbsolute(ENV_FROM) || !existsSync(ENV_FROM) || !statSync(ENV_FROM).isDirectory())) {
    throw new Stop("Refusing to run — --env-from needs the absolute path of an existing folder. Nothing was started.", 2);
  }
  // Review N-2: two .env sources would mix (Next and global-setup also read ./.env) — refuse instead.
  if (ENV_FROM !== null && existsSync(join(ROOT, ".env"))) throw new Stop("Refusing to run — --env-from is for a folder without its own .env, but this folder has one. Nothing was started.", 2);
  const path = join(ENV_FROM ?? ROOT, ".env");
  if (!existsSync(path)) throw new Stop(`Refusing to run — no .env in ${ENV_FROM === null ? "the project folder" : "the --env-from folder"}. Nothing was started.`, 2);
  return parse(readFileSync(path));
}

/** Read-only: identity, migrations, seeded roles. Returns the verified Test branch / endpoint ids (not secrets). */
async function verifyTestDatabase(fileEnv: Record<string, string>): Promise<{ branchId: string; endpointId: string }> {
  const guardEnv = { ...fileEnv, E2E_DATABASE_URL: fileEnv.TEST_DATABASE_URL };
  const target = resolveRunTarget(guardEnv, E2E_TEST_TARGET); // throws TargetGuardError (names only)
  const client = new pg.Client({ connectionString: fileEnv.TEST_DATABASE_URL, connectionTimeoutMillis: TIMEOUT.connectMs, statement_timeout: TIMEOUT.connectMs });
  try {
    await client.connect();
  } catch {
    throw new Stop("Could not connect to the Test database (TEST_DATABASE_URL) within 20 s — is the Neon branch awake and the URL current? Nothing was started.", 2);
  }
  try {
    await client.query("BEGIN READ ONLY");
    const { rows } = await client.query<{ branch: string | null; endpoint: string | null }>(IDENTITY_SQL);
    assertRunIdentity(rows[0], target, E2E_TEST_TARGET);

    const applied = new Set(
      (await client.query<{ migration_name: string }>(`SELECT migration_name FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL`)).rows.map((r) => r.migration_name),
    );
    const dir = join(ROOT, "prisma", "migrations");
    const expected = readdirSync(dir).filter((n) => statSync(join(dir, n)).isDirectory());
    const missing = expected.filter((n) => !applied.has(n));
    if (missing.length) {
      throw new Stop(`Test is behind the code: ${missing.length} migration(s) not applied (${missing.slice(0, 5).join(", ")}${missing.length > 5 ? ", …" : ""}). This script never migrates — ask the owner to approve applying them to Test. Nothing was started.`, 2);
    }
    const roles = (await client.query<{ key: string }>(`SELECT key FROM role WHERE key = ANY($1)`, [REQUIRED_ROLES])).rows.map((r) => r.key);
    const noRole = REQUIRED_ROLES.filter((k) => !roles.includes(k));
    if (noRole.length) throw new Stop(`Test is not seeded (role ${noRole.join(", ")} missing). This script never seeds — ask the owner. Nothing was started.`, 2);
    await client.query("ROLLBACK");
    log(`target verified (read-only): Test branch ${target.branchId} / endpoint ${target.endpointId}; not development, not production; ${expected.length}/${expected.length} migrations applied; roles present.`);
    return { branchId: target.branchId, endpointId: target.endpointId };
  } finally {
    await client.end().catch(() => undefined);
  }
}

// ───────────────────────── main ─────────────────────────

async function main(): Promise<number> {
  const started = Date.now();
  const fileEnv = loadEnvFile();
  const redact = makeRedactor(fileEnv);
  redactAll = redact;
  const extraArgs = process.argv.slice(2);

  log("step 1/5 — verifying the database target (Test only) …");
  await verifyTestDatabase(fileEnv);
  const testUrl = fileEnv.TEST_DATABASE_URL;

  if (!(await portIsFree(PORT))) throw new Stop(`Port ${PORT} is in use — stop whatever runs there (e.g. a dev server) and try again. Nothing was started.`, 2);

  // Every child gets the verified Test URL for both database variables: process values beat anything Next loads from .env.
  const dbEnv = { DATABASE_URL: testUrl, DIRECT_URL: testUrl };

  log("step 2/5 — production build (next build) …");
  // --env-from: no ./.env for Next to load, so hand it the file's values (never the Test URL variable or the mail key).
  const buildFileEnv = ENV_FROM === null ? {} : Object.fromEntries(Object.entries(fileEnv).filter(([k]) => k !== "TEST_DATABASE_URL" && k !== "RESEND_API_KEY"));
  const build = await runNode("next build", [join(ROOT, "node_modules/next/dist/bin/next"), "build"], { ...buildFileEnv, ...process.env, ...dbEnv, NODE_ENV: "production" }, TIMEOUT.buildMs, redact);
  if (build === "timeout") throw new Stop("The build took longer than 20 min.", 5);
  if (build !== 0) throw new Stop(`The build failed (exit ${build}) — see the output above. Nothing was started.`, 3);
  const standalone = join(ROOT, ".next", "standalone");
  if (!existsSync(join(standalone, "server.js"))) throw new Stop("The build produced no .next/standalone/server.js.", 3);
  cpSync(join(ROOT, ".next", "static"), join(standalone, ".next", "static"), { recursive: true });
  if (existsSync(join(ROOT, "public"))) cpSync(join(ROOT, "public"), join(standalone, "public"), { recursive: true });
  // Review I1: Next copies the project's .env into the standalone folder and server.js would load it. Remove it, so the
  // server sees only the environment built below (and the build output holds no secrets).
  for (const f of readdirSync(standalone)) if (f.startsWith(".env")) rmSync(join(standalone, f), { force: true });

  log(`step 3/5 — starting the server on ${BASE} (database: Test) …`);
  // Review L2: the build can take minutes — check the port again right before starting.
  if (!(await portIsFree(PORT))) throw new Stop(`Port ${PORT} was taken during the build — stop whatever runs there and try again. Nothing was started.`, 4);
  const storageDir = mkdtempSync(join(tmpdir(), "school-erp-e2e-"));
  storageDirOfRun = storageDir;
  mkdirSync(join(ROOT, "playwright", ".cache"), { recursive: true });
  const serverLogPath = join(ROOT, "playwright", ".cache", "e2e-server.log");
  const serverLog = createWriteStream(serverLogPath);
  const serverEnv: NodeJS.ProcessEnv = {
    ...process.env,
    ...fileEnv,
    ...dbEnv,
    NODE_ENV: "production",
    PORT: String(PORT),
    HOSTNAME: HOST,
    APP_URL: BASE,
    PRIVATE_STORAGE_DRIVER: "local",
    PRIVATE_STORAGE_LOCAL_DIR: storageDir,
    PUBLIC_MEDIA_DRIVER: "local",
    EMAIL_PROVIDER: "log", // never send real email from a test run
    AI_PROVIDER: "none",
    RATE_LIMIT_DRIVER: "postgres",
    TRUSTED_PROXY_HOPS: "1", // each Playwright project's X-Forwarded-For is its client IP
  };
  for (const k of ["TEST_DATABASE_URL", "RESEND_API_KEY"]) delete serverEnv[k]; // effective since the standalone .env is removed (I1)
  const server = spawn(process.execPath, [join(standalone, "server.js")], { cwd: standalone, env: serverEnv, stdio: ["ignore", "pipe", "pipe"] });
  children.add(server);
  pipeRedacted(server.stdout, redact, { file: serverLog });
  pipeRedacted(server.stderr, redact, { file: serverLog });
  // Review L2: only OUR server counts — it must announce it is ready, still be running, and answer /login.
  let announcedReady = false;
  server.stdout?.on("data", (d: Buffer) => {
    if (/Ready in|Listening on|started server/i.test(d.toString("utf8"))) announcedReady = true;
  });

  try {
    const deadline = Date.now() + TIMEOUT.serverStartMs;
    for (;;) {
      if (server.exitCode !== null) throw new Stop(`The server stopped during start-up (exit ${server.exitCode}) — see ${serverLogPath} (redacted).`, 4);
      try {
        if (announcedReady && (await fetch(`${BASE}/login`, { signal: AbortSignal.timeout(5_000) })).status === 200) {
          await new Promise((r) => setTimeout(r, 500));
          if (server.exitCode === null) break; // a foreign server answering while ours died (EADDRINUSE) is refused below
        }
      } catch {
        /* not up yet */
      }
      if (Date.now() > deadline) throw new Stop(`The server did not answer /login within 2 min — see ${serverLogPath} (redacted).`, 4);
      await new Promise((r) => setTimeout(r, 1_000));
    }
    log("server is up.");

    log(`step 4/5 — Playwright on ${PROJECTS.join(", ")} (limit 60 min) …`);
    // --env-from: global-setup reads the allow-list ids and SESSION_SECRET from ./.env — give it the file's values instead.
    const pwEnv = playwrightEnv(ENV_FROM === null ? {} : fileEnv, process.env, { baseUrl: BASE, testUrl });
    playwrightOn = { testUrl, fileEnv };
    const pw = await runNode("Playwright", [join(ROOT, "node_modules/@playwright/test/cli.js"), "test", ...PROJECTS.map((p) => `--project=${p}`), ...extraArgs], pwEnv, TIMEOUT.playwrightMs, redact);
    if (pw === "timeout") {
      await teardownAfterKill(testUrl, fileEnv);
      playwrightOn = null;
      throw new Stop("Playwright took longer than 60 min.", 5);
    }
    playwrightOn = null;
    return pw === 0 ? 0 : 1;
  } finally {
    log("step 5/5 — stopping the server and removing the temporary storage folder …");
    killTree(server);
    serverLog.end();
    removeRunFiles();
    const errors = existsSync(serverLogPath)
      ? readFileSync(serverLogPath, "utf8").split("\n").filter((l) => /error/i.test(l)).slice(0, 20)
      : [];
    if (errors.length) log(`server error lines (first ${errors.length}, redacted; full log ${serverLogPath}):\n${errors.join("\n")}`);
    log(`finished in ${Math.round((Date.now() - started) / 60_000)} min.`);
  }
}

/** Ctrl+C: the handler below ends the process once the teardown is done; the normal flow must not exit before it. */
let interrupted = false;
process.on("SIGINT", () => {
  interrupted = true;
  log("interrupted — stopping child processes and removing this run's temporary files.");
  for (const c of children) killTree(c);
  removeRunFiles();
  const on = playwrightOn;
  playwrightOn = null; // a second Ctrl+C exits at once
  void (on ? teardownAfterKill(on.testUrl, on.fileEnv) : Promise.resolve()).finally(() => {
    rmSync(CREDENTIALS_FILE, { force: true });
    process.exit(130);
  });
  if (!on) process.exit(130);
});

main()
  .then((code) => {
    if (interrupted) return;
    log(code === 0 ? "RESULT: all e2e tests passed (Test branch)." : "RESULT: some e2e tests FAILED — see the list above.");
    process.exit(code);
  })
  .catch((e: unknown) => {
    if (interrupted) return;
    for (const c of children) killTree(c);
    if (e instanceof Stop) {
      log(`STOPPED: ${redactAll(e.message)}`);
      process.exit(e.code);
    }
    if (e instanceof TargetGuardError) {
      log(`REFUSED: ${e.message}`);
      process.exit(2);
    }
    // Unknown error: the redacted message only, never the stack.
    const msg = e instanceof Error ? redactAll(e.message) : "unknown error";
    log(`ERROR: ${msg}`);
    process.exit(1);
  });
