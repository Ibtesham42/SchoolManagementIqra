import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { integrationEnabled } from "../test-scope";
import { absentCounterKeys, counterStep, protectedCleanup } from "./run-cleanup";
import { ledgerClosureSteps } from "./run-closure";
import { prismaRunner, RunLedger } from "./run-ledger";

/**
 * Phase 1 integration tests against a real Postgres (Neon "test" branch).
 * Requires TEST_DATABASE_URL with migrations applied: run
 *   DIRECT_URL=<test branch direct URL> npx prisma migrate deploy
 * Skipped (reported as skipped, not passed) when TEST_DATABASE_URL is absent.
 */
// KI-043: runs only via `npm run test:integration` (explicit opt-in) AND with TEST_DATABASE_URL.
const enabled = integrationEnabled();

// Modules that open a DB connection are only loaded when a test database is configured.
const load = async () => ({
  ...(await import("@/lib/db")),
  ...(await import("@/lib/sequence")),
  ...(await import("@/lib/usage")),
  ...(await import("@/lib/rate-limit")),
  ...(await import("@/lib/auth/password")),
  ...(await import("@/lib/auth/session")),
  ...(await import("@/modules/identity/auth.service")),
  ...(await import("@/lib/errors")),
});
const m = enabled ? await load() : (null as unknown as Awaited<ReturnType<typeof load>>);

describe.skipIf(!enabled)("Phase 1 — database integration", () => {
  const { prisma, nextSequence, consume, hit, hashPassword, validateSessionToken, revokeAllSessions, login } = m ?? {};
  const { MAX_FAILED_ATTEMPTS, QuotaExceededError } = m ?? {};

  const run = `t${Date.now().toString(36)}`;
  /** Exact ids this run created (owner rule 2026-12-16): afterAll deletes only these and rows found through them. */
  let ledger: RunLedger | undefined;
  /** Sequence-counter keys that did not exist before this run (read in beforeAll). */
  let createdCounters: string[] = [];
  /** Records a row this run created and returns it. */
  const own = <T extends { id: string } | null | undefined>(table: string, row: T): T => {
    ledger!.record(table, row?.id);
    return row;
  };
  const ipHash = `ip-${run}`;

  beforeAll(async () => {
    ledger = await RunLedger.begin(prismaRunner(m.prisma), run, "phase1");
    // Counters this run may create; only keys absent now may be removed afterwards (a counter is never lowered).
    createdCounters = await absentCounterKeys(prismaRunner(m.prisma), [`test:${run}`, `test:rb:${run}`, `test:raw:${run}`]);
    const teacher = own("role", await prisma.role.upsert({
      where: { key: `TEST_ROLE_${run}` },
      create: { key: `TEST_ROLE_${run}`, name: "Test role" },
      update: {},
    }));
    const perm = await prisma.permission.upsert({
      where: { key: "student.read" },
      create: { key: "student.read", module: "student", description: "View student records" },
      update: {},
    });
    await prisma.rolePermission.create({ data: { roleId: teacher.id, permissionId: perm.id, scope: "ASSIGNED" } });
    own("user", await prisma.user.create({
      data: {
        username: `${run}-user`,
        displayName: "Integration User",
        passwordHash: await hashPassword("correct horse battery"),
        roles: { create: { roleId: teacher.id } },
      },
    }));
  });

  afterAll(async () => {
    const { prisma } = m;
    if (!prisma) return;
    try {
      if (!ledger) return; // beforeAll failed before anything was created
      const db = prismaRunner(prisma);
      // Exact ids and exact counter keys only (the test:… counters carry this run's id and were absent before it).
      await protectedCleanup(db, ledger, [...(await ledgerClosureSteps(db, ledger)).steps, await counterStep(db, createdCounters)]);
    } finally {
      await prisma.$disconnect();
    }
  }, 120_000);

  it("50 concurrent sequence calls yield 50 unique consecutive numbers", async () => {
    const key = `test:${run}`;
    const values = await Promise.all(
      // KI-044: explicit limits — 50 transactions share a pool of 5 over a remote link; Prisma's 2 s default
      // maxWait is too short. Uniqueness assertions below are unchanged.
      Array.from({ length: 50 }, () => prisma.$transaction((tx) => nextSequence(tx, key), { maxWait: 60_000, timeout: 60_000 })),
    );
    expect(new Set(values).size).toBe(50);
    expect([...values].sort((a, b) => a - b)).toEqual(Array.from({ length: 50 }, (_, i) => i + 1));
  });

  it("a rolled-back transaction does not consume a sequence number", async () => {
    const key = `test:rb:${run}`;
    await prisma.$transaction((tx) => nextSequence(tx, key));
    await expect(
      prisma.$transaction(async (tx) => {
        await nextSequence(tx, key);
        throw new Error("rollback");
      }),
    ).rejects.toThrow("rollback");
    expect(await prisma.$transaction((tx) => nextSequence(tx, key))).toBe(2);
  });

  it("login creates a session whose context carries scoped permissions; revocation ends it", async () => {
    const result = await login({ username: `${run}-user`, password: "correct horse battery", remember: false }, { ipHash });
    const ctx = await validateSessionToken(result.token);
    expect(ctx?.username).toBe(`${run}-user`);
    expect(ctx?.permissions.get("student.read")).toEqual(new Set(["ASSIGNED"]));
    await revokeAllSessions(ctx!.userId);
    expect(await validateSessionToken(result.token)).toBeNull();
  });

  it("locks the account after repeated failures with a generic error", async () => {
    for (let i = 0; i < MAX_FAILED_ATTEMPTS; i++) {
      await expect(login({ username: `${run}-user`, password: "wrong password!!", remember: false }, { ipHash })).rejects.toThrow(
        "Invalid username or password.",
      );
    }
    // Correct password is now rejected too, with the same message (no enumeration).
    await expect(
      login({ username: `${run}-user`, password: "correct horse battery", remember: false }, { ipHash }),
    ).rejects.toThrow("Invalid username or password.");
    const audit = await prisma.auditLog.findFirst({ where: { action: "auth.locked" }, orderBy: { at: "desc" } });
    expect(audit).not.toBeNull();
  });

  it("all 13 roles: permissions loaded from the DB through a real session match the catalog exactly", async () => {
    const { ROLES, normalizeGrant } = await import("@/lib/rbac/catalog");
    const { createSession } = await import("@/lib/auth/session");
    // KI-044: full catalog (82 / 13 / 271) in one batched transaction, verified exactly — no user, no Super Admin.
    await (await import("./catalog-setup")).ensureCatalog();
    const permIds = new Map((await prisma.permission.findMany()).map((p) => [p.key, p.id]));
    for (const def of ROLES) {
      const roleKey = `${def.key}_${run}`;
      const role = own("role", await prisma.role.create({ data: { key: roleKey, name: def.name, isSystem: false } }));
      await prisma.rolePermission.createMany({
        data: def.grants.map((g) => {
          const { key, scope } = normalizeGrant(g);
          return { roleId: role.id, permissionId: permIds.get(key)!, scope };
        }),
      });
      const user = own("user", await prisma.user.create({
        data: { username: `${run}-user-${def.key.toLowerCase()}`, displayName: def.name, passwordHash: "x", roles: { create: { roleId: role.id } } },
      }));
      const { token } = await createSession(user.id, { long: false });
      const ctx = (await validateSessionToken(token))!;
      const expected = new Map(def.grants.map((g) => [normalizeGrant(g).key, normalizeGrant(g).scope]));
      expect(ctx.permissions.size).toBe(expected.size);
      for (const [perm, scope] of expected) expect([...ctx.permissions.get(perm)!]).toEqual([scope]);
      await prisma.role.update({ where: { id: role.id }, data: { key: `TEST_ROLE_${run}_${def.key}` } });
    }
  });

  it("deactivated users' sessions stop working immediately", async () => {
    const user = await prisma.user.findUniqueOrThrow({ where: { username: `${run}-user` } });
    await prisma.user.update({ where: { id: user.id }, data: { lockedUntil: null, failedLoginCount: 0 } });
    const { createSession } = await import("@/lib/auth/session");
    const { token } = await createSession(user.id, { long: false });
    expect(await validateSessionToken(token)).not.toBeNull();
    await prisma.user.update({ where: { id: user.id }, data: { isActive: false } });
    expect(await validateSessionToken(token)).toBeNull();
    expect(await prisma.session.count({ where: { userId: user.id } })).toBe(0);
    await prisma.user.update({ where: { id: user.id }, data: { isActive: true } });
  });

  it("audit entries roll back with their transaction (no orphan audit rows)", async () => {
    const { audit } = await import("@/lib/audit");
    const action = `test.rollback.${run}`;
    await expect(
      prisma.$transaction(async (tx) => {
        await audit(tx, { userId: null }, { action, entityType: "Test" });
        throw new Error("abort");
      }),
    ).rejects.toThrow("abort");
    expect(await prisma.auditLog.count({ where: { action } })).toBe(0);
    await prisma.$transaction((tx) => audit(tx, { userId: null }, { action, entityType: "Test", after: { passwordHash: "secret" } }));
    const row = await prisma.auditLog.findFirstOrThrow({ where: { action } });
    expect(row.after).toEqual({ passwordHash: "[REDACTED]" });
  });

  it("50 parallel sequence calls on independent connections (true concurrency) stay unique", async () => {
    const { default: pg } = await import("pg");
    const key = `test:raw:${run}`;
    const clients = await Promise.all(
      Array.from({ length: 50 }, async () => {
        // KI-044: explicit limits for 50 simultaneous remote connections (assertions unchanged).
        const c = new pg.Client({ connectionString: process.env.TEST_DATABASE_URL, connectionTimeoutMillis: 60_000, statement_timeout: 60_000, query_timeout: 60_000 });
        await c.connect();
        return c;
      }),
    );
    try {
      // Each client opens its own transaction; all 50 contend for the same counter row at once.
      const values = await Promise.all(
        clients.map(async (c) => {
          await c.query("BEGIN");
          const r = await c.query<{ value: number }>(
            `INSERT INTO sequence_counter (key, value, updated_at) VALUES ($1, 1, now())
             ON CONFLICT (key) DO UPDATE SET value = sequence_counter.value + 1, updated_at = now() RETURNING value`,
            [key],
          );
          await new Promise((res) => setTimeout(res, 5)); // hold the lock briefly to force contention
          await c.query("COMMIT");
          return r.rows[0].value;
        }),
      );
      expect(new Set(values).size).toBe(50);
      expect(Math.max(...values)).toBe(50);
    } finally {
      await Promise.all(clients.map((c) => c.end()));
    }
  });

  it("rate limiter blocks after the limit within a window", async () => {
    const rule = { name: `test-rl-${run}`, limit: 3, windowSeconds: 60 };
    const results = [];
    for (let i = 0; i < 4; i++) results.push((await hit(rule, "subject")).allowed);
    expect(results).toEqual([true, true, true, false]);
  });

  it("usage guard stops at the cap and never calls past it", async () => {
    // The counter is shared, so nothing is deleted (KI-136): the cap sits two above whatever today's row already holds.
    const today = async () => (await prisma.usageCounter.findFirst({ where: { metric: "media.uploads" }, orderBy: { day: "desc" } }));
    const latest = await today();
    const used = latest && latest.day.toISOString().slice(0, 10) === new Date().toISOString().slice(0, 10) ? latest.count : 0;
    process.env.USAGE_CAP_MEDIA_UPLOADS = String(used + 2);
    await consume("media.uploads");
    const second = await consume("media.uploads");
    expect(second.level).toBe("exhausted");
    await expect(consume("media.uploads")).rejects.toBeInstanceOf(QuotaExceededError);
    expect((await today())?.count).toBe(used + 2);
    delete process.env.USAGE_CAP_MEDIA_UPLOADS;
  });
});
