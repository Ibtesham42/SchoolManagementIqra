import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import type { Prisma } from "@/generated/prisma/client";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { CleanupStopped, clearColumnStep, discoverIds, idStep, KI125_RUN_IDS, ledgerUserSteps, protectedCleanup, retainedIds } from "../integration/run-cleanup";
import { listLedgerFiles, RunLedger, validateLedgerFile, type SqlRunner } from "../integration/run-ledger";
import { staffFixtureSteps } from "../integration/staff-fixture";

/**
 * Integration-test cleanup remediation (owner-approved plan 2026-12-20), proven OFFLINE: the real ledger and the real
 * exact-id cleanup helpers run against an in-memory Postgres (PGlite) with EVERY migration applied (constraints and
 * the append-only audit_log trigger included). No network; no Test / Production database.
 */
const ROOT = join(__dirname, "..", "..");
let pg: PGlite;
let db: SqlRunner;
let dir: string;
const cuid = () => `c${randomBytes(12).toString("hex").slice(0, 23)}`;
const q = async <T,>(sql: string, params: unknown[] = []) => (await pg.query<T>(sql, params)).rows;
const count = async (table: string, ids: string[]) => (await q<{ n: number }>(`SELECT count(*)::int AS n FROM "${table}" WHERE id = ANY($1)`, [ids]))[0]!.n;
let roleId: string;
let runSeq = 0;
const newRun = () => `ut${(Date.now() + runSeq++).toString(36)}`;

async function user(username: string, opts: { createdAt?: string } = {}): Promise<string> {
  const id = cuid();
  await q(`INSERT INTO "user" (id, username, display_name, password_hash, updated_at, created_at) VALUES ($1, $2, 'Synthetic', 'x', now(), COALESCE($3::timestamptz, now()))`, [id, username, opts.createdAt ?? null]);
  await q(`INSERT INTO user_role (user_id, role_id) VALUES ($1, $2)`, [id, roleId]);
  await q(`INSERT INTO session (id, token_hash, user_id, expires_at) VALUES ($1, $2, $3, now() + interval '1 day')`, [cuid(), randomBytes(16).toString("hex"), id]);
  return id;
}
async function department(code: string, opts: { createdAt?: string } = {}): Promise<string> {
  const id = cuid();
  await q(`INSERT INTO department (id, code, name, name_key, updated_at, created_at) VALUES ($1, $2, $3, $4, now(), COALESCE($5::timestamptz, now()))`, [id, code.toUpperCase(), code, code.toLowerCase(), opts.createdAt ?? null]);
  return id;
}
const LONG_AGO = "2001-01-01T00:00:00Z";

beforeAll(async () => {
  let vector: unknown;
  try {
    ({ vector } = await import("@electric-sql/pglite/vector"));
  } catch {
    /* not needed if no migration uses it */
  }
  pg = new PGlite(vector ? { extensions: { vector: vector as never } } : {});
  const dirs = readdirSync(join(ROOT, "prisma", "migrations")).filter((d) => existsSync(join(ROOT, "prisma", "migrations", d, "migration.sql"))).sort();
  for (const d of dirs) await pg.exec(readFileSync(join(ROOT, "prisma", "migrations", d, "migration.sql"), "utf8"));
  db = {
    rows: async <T,>(s: Prisma.Sql) => (await pg.query<T>(s.text, s.values as unknown[])).rows,
    exec: async (s: Prisma.Sql) => (await pg.query(s.text, s.values as unknown[])).affectedRows ?? 0,
  };
  roleId = cuid();
  await q(`INSERT INTO role (id, key, name, updated_at) VALUES ($1, 'UNIT_ROLE', 'Unit role', now())`, [roleId]);
  dir = mkdtempSync(join(tmpdir(), "it-ledger-"));
}, 120_000);

afterAll(() => rmSync(dir, { recursive: true, force: true }));

beforeEach(() => {
  for (const f of readdirSync(dir)) rmSync(join(dir, f), { force: true });
});

describe("run ledger", () => {
  it("takes the run start from the database clock and writes the ledger file after every record", async () => {
    const run = newRun();
    const l = await RunLedger.begin(db, run, "unit-suite", dir);
    const [{ now }] = await q<{ now: Date }>(`SELECT now() AS now`);
    expect(l.startedAt.getTime()).toBeLessThanOrEqual(now.getTime());
    const id = cuid();
    expect(l.record("department", id, id, null, undefined)).toEqual([id]);
    const onDisk = validateLedgerFile(JSON.parse(readFileSync(l.file, "utf8")));
    expect("ledger" in onDisk && onDisk.ledger.rows).toEqual({ department: [id] });
  });

  it("refuses malformed run ids, suites, tables and ids, and a second ledger for the same run", async () => {
    await expect(RunLedger.begin(db, "BAD RUN", "s", dir)).rejects.toThrow(/run id/);
    await expect(RunLedger.begin(db, newRun(), "Bad Suite", dir)).rejects.toThrow(/suite/);
    const run = newRun();
    const l = await RunLedger.begin(db, run, "s", dir);
    expect(() => l.record("user; DROP", "x")).toThrow(/table/);
    expect(() => l.record("user", "a'; --")).toThrow(/malformed id/);
    await expect(RunLedger.begin(db, run, "s", dir)).rejects.toThrow(/already exists/);
  });

  it("a clean finish removes the file; an incomplete one keeps it for review, and listing it is read-only", async () => {
    const a = await RunLedger.begin(db, newRun(), "s", dir);
    a.finish({ remaining: {} });
    expect(existsSync(a.file)).toBe(false);
    const b = await RunLedger.begin(db, newRun(), "s", dir);
    b.record("department", cuid());
    b.finish({ remaining: { department: 1 }, stoppedBecause: "unit" });
    const listed = listLedgerFiles(dir);
    expect(listed).toHaveLength(1);
    expect(listed[0]!.ledger).toMatchObject({ run: b.run, status: "incomplete", remaining: { department: 1 }, stoppedBecause: "unit" });
    expect(validateLedgerFile({ ...listed[0]!.ledger, rows: { department: ["x'"] } })).toEqual({ error: "bad ids for department" });
  });
});

describe("exact-id cleanup", () => {
  it("deletes only the run's own rows; a pre-existing row with a run id in the plan stops everything first", async () => {
    const run = newRun();
    const l = await RunLedger.begin(db, run, "s", dir);
    const before = await department(`OLD${run}`.slice(0, 20), { createdAt: LONG_AGO }); // pre-existing data
    const own = await department(`NEW${run}`.slice(0, 20));
    l.record("department", own);
    // A plan that (wrongly) includes the pre-existing id: ownership fails → nothing deleted.
    const bad = await idStep(db, l, "department", [own, before]);
    await expect(protectedCleanup(db, l, [bad])).rejects.toBeInstanceOf(CleanupStopped);
    expect(await count("department", [own, before])).toBe(2);
    expect(listLedgerFiles(dir).find((f) => f.ledger?.run === run)?.ledger?.status).toBe("incomplete");
  });

  it("removes exactly the planned ids, leaves-first, and reports ledger rows no step covered", async () => {
    const run = newRun();
    const l = await RunLedger.begin(db, run, "s", dir);
    const other = await department(`OTH${run}`.slice(0, 20)); // created in the run window but not this run's (not in the ledger)
    const a = await department(`A${run}`.slice(0, 20));
    const b = await department(`B${run}`.slice(0, 20));
    l.record("department", a, b);
    const removed = await protectedCleanup(db, l, [await idStep(db, l, "department", [a])]);
    expect(removed).toEqual({ department: 1 });
    expect(await count("department", [a])).toBe(0);
    expect(await count("department", [b, other])).toBe(2); // b: recorded but not planned → kept and reported
    expect(listLedgerFiles(dir).find((f) => f.ledger?.run === run)?.ledger).toMatchObject({ status: "incomplete", remaining: { department: 1 } });
  });

  it("discovery returns only rows referencing run-owned ids and created after the run started", async () => {
    const run = newRun();
    const l = await RunLedger.begin(db, run, "s", dir);
    const mine = await user(`${run}-hr`);
    const theirs = await user(`zz${run}-hr`);
    const old = await user(`${run}-old`, { createdAt: LONG_AGO });
    await q(`UPDATE session SET created_at = $1 WHERE user_id = $2`, [LONG_AGO, old]); // a session from before the run
    const sessions = await discoverIds(db, l, "session", [{ column: "user_id", in: [mine, old] }]);
    const expected = (await q<{ id: string }>(`SELECT id FROM session WHERE user_id = $1`, [mine])).map((r) => r.id);
    expect(sessions).toEqual(expected); // `old`'s session predates the run; `theirs` is never referenced
    expect(await discoverIds(db, l, "session", [{ column: "user_id", in: [] }])).toEqual([]);
    await expect(discoverIds(db, l, "session", [])).rejects.toThrow(/ownership condition/);
    expect(theirs).toBeTruthy();
  });

  it("ledger users: sessions, role links and users go; a user created before the run is never deleted", async () => {
    const run = newRun();
    const l = await RunLedger.begin(db, run, "s", dir);
    const u1 = await user(`${run}-hr`);
    const u2 = await user(`${run}-acc`);
    const outsider = await user(`x${run}-hr`);
    l.record("user", u1, u2);
    await protectedCleanup(db, l, await ledgerUserSteps(db, l));
    expect(await count("user", [u1, u2])).toBe(0);
    expect(await count("user", [outsider])).toBe(1);
    expect((await q<{ n: number }>(`SELECT count(*)::int AS n FROM session WHERE user_id = ANY($1)`, [[u1, u2]]))[0]!.n).toBe(0);
    expect(existsSync(l.file)).toBe(false);

    const run2 = newRun();
    const l2 = await RunLedger.begin(db, run2, "s", dir);
    const preExisting = await user(`${run2}-old`, { createdAt: LONG_AGO });
    l2.record("user", preExisting); // even if a ledger names it, it predates the run
    await expect(protectedCleanup(db, l2, await ledgerUserSteps(db, l2))).rejects.toBeInstanceOf(CleanupStopped);
    expect(await count("user", [preExisting])).toBe(1);
  });

  it("KI-125: a plan that reaches a retained row deletes nothing", async () => {
    const kept = await user(`${KI125_RUN_IDS[0]}-teacher`, { createdAt: LONG_AGO });
    expect((await retainedIds(db)).has(kept)).toBe(true);
    const run = newRun();
    const l = await RunLedger.begin(db, run, "s", dir);
    const mine = await user(`${run}-t`);
    l.record("user", mine);
    const steps = [await idStep(db, l, "user", [mine, kept], [{ column: "id", in: [mine, kept] }])];
    await expect(protectedCleanup(db, l, steps)).rejects.toThrow(/KI-125/);
    expect(await count("user", [mine, kept])).toBe(2);
  });

  it("a delete whose count differs from the plan stops the remaining steps", async () => {
    const run = newRun();
    const l = await RunLedger.begin(db, run, "s", dir);
    const a = await department(`C${run}`.slice(0, 20));
    const b = await department(`D${run}`.slice(0, 20));
    l.record("department", a, b);
    const first = await idStep(db, l, "department", [a]);
    const lying = { ...first, remove: async () => ({ count: 0 }) };
    const second = await idStep(db, l, "department", [b]);
    await expect(protectedCleanup(db, l, [lying, second])).rejects.toThrow(/STOPPED/);
    expect(await count("department", [b])).toBe(1); // later step not run
  });

  it("refuses unsafe identifiers and a step without a second marker", async () => {
    const l = await RunLedger.begin(db, newRun(), "s", dir);
    await expect(idStep(db, l, 'department" --', [])).rejects.toThrow(/identifier/);
    await expect(idStep(db, l, "user_role", ["x"])).rejects.toThrow(/created_at/); // no created_at, no condition
    await expect(clearColumnStep(db, l, "user", "employee_id; DROP", [])).rejects.toThrow(/identifier/);
  });

  it("staff fixtures: unlinks run users, removes run employees / designations / departments; reused ones stay", async () => {
    const run = newRun();
    const l = await RunLedger.begin(db, run, "s", dir);
    const reused = await department(`R${run}`.slice(0, 20), { createdAt: LONG_AGO }); // existed before: not recorded
    const dept = await department(`FX${run}`.slice(0, 20));
    const desig = cuid();
    await q(`INSERT INTO designation (id, code, name, name_key, staff_type, updated_at) VALUES ($1, $2, $3, $4, 'TEACHING', now())`, [desig, `FX${run}-T`.toUpperCase().slice(0, 20), `FX${run}-T`, `fx${run}-t`]);
    const emp = cuid();
    await q(
      `INSERT INTO employee (id, employee_code, staff_type, appointment_type, first_name, full_name, full_name_normalized, dob, gender, personal_phone, department_id, designation_id, joining_date, updated_at)
       VALUES ($1, $2, 'TEACHING', 'PERMANENT', 'Fixture', 'Fixture Teacher', 'fixture teacher', '1985-01-01', 'OTHER', '9000000000', $3, $4, '2020-06-01', now())`,
      [emp, `FIX-${run}`.slice(0, 32), dept, desig],
    );
    const u = await user(`${run}-t`);
    await q(`UPDATE "user" SET employee_id = $1 WHERE id = $2`, [emp, u]);
    l.record("user", u);
    l.record("department", dept);
    l.record("designation", desig);
    l.record("employee", emp);
    await protectedCleanup(db, l, [...(await staffFixtureSteps(db, l)), ...(await ledgerUserSteps(db, l))]);
    expect(await count("employee", [emp])).toBe(0);
    expect(await count("designation", [desig])).toBe(0);
    expect(await count("department", [dept])).toBe(0);
    expect(await count("department", [reused])).toBe(1);
    expect(await count("user", [u])).toBe(0);
  });
});
