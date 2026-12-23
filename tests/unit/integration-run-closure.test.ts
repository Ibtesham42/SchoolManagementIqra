import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import type { Prisma } from "@/generated/prisma/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ledgerClosureSteps, NEVER_PLANNED, outsideReferences, plannedStorageKeys, readSchema } from "../integration/run-closure";
import { CleanupStopped, protectedCleanup, type LockedRunner } from "../integration/run-cleanup";
import { prismaRunner, RunLedger, type SqlRunner } from "../integration/run-ledger";

/**
 * Integration cleanup remediation, proven OFFLINE: the foreign-key closure (`ledgerClosureSteps`) against an in-memory
 * Postgres (PGlite) with EVERY migration applied. It must plan exactly this run's rows — the ledger's and the rows that
 * hang off them, created after the run started — and never a row that existed before the run, even when it is linked to
 * a run row. No network; no Test / Production database.
 */
const ROOT = join(__dirname, "..", "..");
let pg: PGlite;
let db: SqlRunner;
let dir: string;
let roleId: string;
const cuid = () => `c${randomBytes(12).toString("hex").slice(0, 23)}`;
const q = async <T,>(sql: string, params: unknown[] = []) => (await pg.query<T>(sql, params)).rows;
const exists = async (table: string, id: string) => (await q<{ n: number }>(`SELECT count(*)::int AS n FROM "${table}" WHERE id = $1`, [id]))[0]!.n === 1;
const LONG_AGO = "2001-01-01T00:00:00Z";
let seq = 0;
const newRun = () => `uc${(Date.now() + seq++).toString(36)}`;
const runner = (x: { query: PGlite["query"] }): SqlRunner => ({
  rows: async <T,>(s: Prisma.Sql) => (await x.query<T>(s.text, s.values as unknown[])).rows,
  exec: async (s: Prisma.Sql) => (await x.query(s.text, s.values as unknown[])).affectedRows ?? 0,
});

async function session(name: string, year: number, createdAt: string | null = null) {
  const id = cuid();
  await q(`INSERT INTO academic_session (id, name, start_date, end_date, updated_at, created_at) VALUES ($1, $2, $3, $4, now(), COALESCE($5::timestamptz, now()))`, [id, name, `${year}-04-01`, `${year + 1}-03-31`, createdAt]);
  return id;
}
async function student(sessionId: string, code: string, createdAt: string | null = null) {
  const id = cuid();
  await q(
    `INSERT INTO student (id, student_code, admission_no, first_name, full_name, full_name_normalized, dob, gender, admission_date, admitted_session_id, updated_at, created_at)
     VALUES ($1, $2, $2, 'Synthetic', 'Synthetic Child', 'synthetic child', '2000-01-01', 'FEMALE', '2010-06-01', $3, now(), COALESCE($4::timestamptz, now()))`,
    [id, code, sessionId, createdAt],
  );
  return id;
}
async function guardian(createdAt: string | null = null) {
  const id = cuid();
  await q(`INSERT INTO guardian (id, name, phone, updated_at, created_at) VALUES ($1, 'Synthetic Parent', '1010000000', now(), COALESCE($2::timestamptz, now()))`, [id, createdAt]);
  return id;
}
async function user(username: string, createdAt: string | null = null) {
  const id = cuid();
  await q(`INSERT INTO "user" (id, username, display_name, password_hash, updated_at, created_at) VALUES ($1, $2, 'Synthetic', 'x', now(), COALESCE($3::timestamptz, now()))`, [id, username, createdAt]);
  await q(`INSERT INTO user_role (user_id, role_id) VALUES ($1, $2)`, [id, roleId]);
  await q(`INSERT INTO session (id, token_hash, user_id, expires_at) VALUES ($1, $2, $3, now() + interval '1 day')`, [cuid(), randomBytes(16).toString("hex"), id]);
  return id;
}
async function master(table: "department" | "designation", code: string, createdAt: string | null = null) {
  const id = cuid();
  const extra = table === "designation" ? ", staff_type" : "";
  const extraVal = table === "designation" ? ", 'TEACHING'" : "";
  await q(`INSERT INTO ${table} (id, code, name, name_key${extra}, updated_at, created_at) VALUES ($1, $2, $3, $4${extraVal}, now(), COALESCE($5::timestamptz, now()))`, [id, code, code, code.toLowerCase(), createdAt]);
  return id;
}
async function employee(code: string, dept: string, desig: string, opts: { createdBy?: string; reportsTo?: string; createdAt?: string } = {}) {
  const id = cuid();
  await q(
    `INSERT INTO employee (id, employee_code, staff_type, appointment_type, first_name, full_name, full_name_normalized, dob, gender, personal_phone, department_id, designation_id, joining_date, created_by_id, reports_to_id, updated_at, created_at)
     VALUES ($1, $2, 'TEACHING', 'CONTRACT', 'Synthetic', 'Synthetic Staff', 'synthetic staff', '1980-01-01', 'MALE', '1010000001', $3, $4, '2020-06-01', $5, $6, now(), COALESCE($7::timestamptz, now()))`,
    [id, code, dept, desig, opts.createdBy ?? null, opts.reportsTo ?? null, opts.createdAt ?? null],
  );
  return id;
}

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
  db = { ...runner(pg), transaction: (fn) => pg.transaction((tx) => fn(runner(tx))) };
  roleId = cuid();
  await q(`INSERT INTO role (id, key, name, updated_at) VALUES ($1, 'UNIT_CLOSURE', 'Unit role', now())`, [roleId]);
  dir = mkdtempSync(join(tmpdir(), "it-closure-"));
}, 180_000);

afterAll(async () => {
  await pg?.close();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

describe("integration cleanup: foreign-key closure over the run ledger", () => {
  it("reads the schema: single-column foreign keys to id, link tables by their two-column primary key", async () => {
    const s = await readSchema(db);
    expect(s.edges).toContainEqual({ child: "student_enrollment", column: "student_id", parent: "student", notNull: true });
    expect(s.edges).toContainEqual({ child: "employee", column: "reports_to_id", parent: "employee", notNull: false });
    // A composite key (section_id, academic_session_id) → section(id, academic_session_id) is followed through section_id.
    expect(s.edges).toContainEqual({ child: "student_enrollment", column: "section_id", parent: "section", notNull: true });
    expect(s.order).toContainEqual({ child: "student_enrollment", column: "section_id", parent: "section", notNull: true });
    expect(s.idTables.has("student")).toBe(true);
    expect(s.pk.get("student_guardian")).toEqual(["student_id", "guardian_id"]);
    expect(s.pk.get("user_role")).toEqual(["user_id", "role_id"]);
  });

  it("removes exactly the run's rows (ledger + rows hanging off them); rows from before the run stay, even when linked to a run row", async () => {
    // Before the run: a session, a student in it and a guardian (all "long ago").
    const oldSession = await session("Old 2001", 2001, LONG_AGO);
    const oldStudent = await student(oldSession, "OLD-1", LONG_AGO);
    const oldGuardian = await guardian(LONG_AGO);
    await q(`INSERT INTO student_guardian (student_id, guardian_id, relation, created_at) VALUES ($1, $2, 'MOTHER', $3)`, [oldStudent, oldGuardian, LONG_AGO]);

    const run = newRun();
    const ledger = await RunLedger.begin(db, run, "unit-closure", dir);
    const u = ledger.record("user", await user(`${run}-hr`))[0]!;
    const s1 = ledger.record("academic_session", await session(`${run} 2002`, 2002))[0]!;
    const c1 = ledger.record("school_class", cuid())[0]!;
    await q(`INSERT INTO school_class (id, code, name, name_key, numeric_level, updated_at) VALUES ($1, 'UC1', 'Unit one', 'unit one', 1, now())`, [c1]);
    // Not in the ledger — a service would create these: a section in the run's session, an enrollment, guardian links.
    const sec = cuid();
    await q(`INSERT INTO section (id, academic_session_id, class_id, name, name_key, code, capacity, updated_at) VALUES ($1, $2, $3, 'A', 'a', 'UC1-A', 40, now())`, [sec, s1, c1]);
    const st = ledger.record("student", await student(s1, `${run}-1`))[0]!;
    const enr = cuid();
    await q(`INSERT INTO student_enrollment (id, student_id, academic_session_id, section_id, enrolled_on, updated_at) VALUES ($1, $2, $3, $4, '2002-06-01', now())`, [enr, st, s1, sec]);
    const g1 = ledger.record("guardian", await guardian())[0]!;
    await q(`INSERT INTO student_guardian (student_id, guardian_id, relation) VALUES ($1, $2, 'FATHER'), ($1, $3, 'MOTHER')`, [st, g1, oldGuardian]);
    // HR: run master data, an employee linked to the run's user (user ↔ employee cycle), and a report found via created_by.
    const dept = ledger.record("department", await master("department", "UCD"))[0]!;
    const desig = ledger.record("designation", await master("designation", "UCT"))[0]!;
    const e1 = ledger.record("employee", await employee("UC-E1", dept, desig, { createdBy: u }))[0]!;
    const e2 = await employee("UC-E2", dept, desig, { createdBy: u, reportsTo: e1 }); // not in the ledger
    await q(`UPDATE "user" SET employee_id = $1 WHERE id = $2`, [e1, u]);

    const { steps, planned } = await ledgerClosureSteps(db, ledger);
    expect(planned).toMatchObject({ section: 1, student_enrollment: 1, student_guardian: 2, employee: 2, session: 1, user_role: 1, user: 1 });
    // The user ↔ employee cycle is broken by clearing a nullable reference on run rows first (never deleting out of order).
    const cleared = steps.findIndex((s) => /^(user\.employee_id|employee\.created_by_id) \(cleared\)$/.test(s.table));
    expect(cleared).toBeGreaterThanOrEqual(0);
    // Children before parents.
    const at = (t: string) => steps.findIndex((s) => s.table === t);
    expect(at("student_enrollment")).toBeLessThan(at("section"));
    expect(at("student_guardian")).toBeLessThan(at("guardian"));
    expect(at("employee")).toBeLessThan(at("department"));
    expect(cleared).toBeLessThan(at("employee"));
    expect(cleared).toBeLessThan(at("user"));

    await protectedCleanup(db, ledger, steps);
    for (const [t, id] of [["student_enrollment", enr], ["section", sec], ["student", st], ["guardian", g1], ["academic_session", s1], ["school_class", c1], ["employee", e1], ["employee", e2], ["department", dept], ["designation", desig], ["user", u]] as const) {
      expect(await exists(t, id), `${t} ${id}`).toBe(false);
    }
    // Before-the-run rows untouched, including the old guardian that was linked to the run's student.
    expect(await exists("academic_session", oldSession)).toBe(true);
    expect(await exists("student", oldStudent)).toBe(true);
    expect(await exists("guardian", oldGuardian)).toBe(true);
    expect((await q<{ n: number }>(`SELECT count(*)::int AS n FROM student_guardian WHERE guardian_id = $1`, [oldGuardian]))[0]!.n).toBe(1);
    expect(existsSync(ledger.file)).toBe(false); // complete → ledger removed
  });

  it("a guardian merged away in the run (no student link left) is removed only when the ledger recorded it (KI-132)", async () => {
    const run = newRun();
    const ledger = await RunLedger.begin(db, run, "unit", dir);
    const s = ledger.record("academic_session", await session(`${run} s`, 1981))[0]!;
    const st = ledger.record("student", await student(s, `${run}-S`))[0]!;
    const kept = await guardian();
    const merged = await guardian();
    const unrecorded = await guardian(); // what the suite left behind before the fix
    const old = await guardian(LONG_AGO);
    await q(`INSERT INTO student_guardian (student_id, guardian_id, relation) VALUES ($1, $2, 'MOTHER')`, [st, kept]);
    await q(`UPDATE guardian SET deleted_at = now() WHERE id = ANY($1)`, [[merged, unrecorded]]);
    ledger.record("guardian", kept, merged);

    const plan = await ledgerClosureSteps(db, ledger);
    expect(plan.planned).toMatchObject({ guardian: 2 });
    await protectedCleanup(db, ledger, plan.steps);
    expect(await exists("guardian", kept)).toBe(false);
    expect(await exists("guardian", merged)).toBe(false);
    expect(await exists("guardian", unrecorded)).toBe(true); // never guessed at: only exact recorded or linked ids go
    expect(await exists("guardian", old)).toBe(true);
    await q(`DELETE FROM guardian WHERE id = ANY($1)`, [[unrecorded, old]]);
  });

  it("a recorded row the suite deleted itself is not reported as left; one still there and not planned is (KI-133)", async () => {
    const run = newRun();
    const own = await RunLedger.begin(db, run, "unit", dir);
    const gone = own.record("guardian", await guardian())[0]!;
    const kept = own.record("guardian", await guardian())[0]!;
    await q(`DELETE FROM guardian WHERE id = $1`, [gone]);
    await protectedCleanup(db, own, (await ledgerClosureSteps(db, own)).steps);
    expect(await exists("guardian", kept)).toBe(false);
    expect(existsSync(own.file)).toBe(false); // complete: nothing to review

    const other = await RunLedger.begin(db, newRun(), "unit", dir);
    const stays = other.record("guardian", await guardian())[0]!;
    await protectedCleanup(db, other, []); // a plan that misses a live row
    expect(JSON.parse(readFileSync(other.file, "utf8"))).toMatchObject({ status: "incomplete", remaining: { guardian: 1 } });
    await q(`DELETE FROM guardian WHERE id = $1`, [stays]);
    rmSync(other.file);
  });

  it("upward only for files and guardians: a guardian and a generated document's file created in the run are removed; older ones stay", async () => {
    const run = newRun();
    const ledger = await RunLedger.begin(db, run, "unit-closure", dir);
    const oldGuardian = await guardian(LONG_AGO);
    const oldFile = cuid();
    await q(`INSERT INTO stored_file (id, visibility, provider, storage_key, original_name, mime_type, size_bytes, sha256, purpose, created_at) VALUES ($1, 'PUBLIC', 'memory', $2, 'old.pdf', 'application/pdf', 3, $3, 'document.pdf', $4)`, [oldFile, `old/${oldFile}`, "0".repeat(64), LONG_AGO]);
    const s1 = ledger.record("academic_session", await session(`${run} 2004`, 2004))[0]!;
    const st = ledger.record("student", await student(s1, `${run}-u`))[0]!;
    const newGuardian = await guardian(); // created by "the approval service": not in the ledger
    await q(`INSERT INTO student_guardian (student_id, guardian_id, relation) VALUES ($1, $2, 'MOTHER'), ($1, $3, 'FATHER')`, [st, newGuardian, oldGuardian]);
    const u = ledger.record("user", await user(`${run}-gen`))[0]!;
    const file = cuid();
    await q(`INSERT INTO stored_file (id, visibility, provider, storage_key, original_name, mime_type, size_bytes, sha256, purpose) VALUES ($1, 'PUBLIC', 'memory', $2, 'c.pdf', 'application/pdf', 3, $3, 'document.pdf')`, [file, `k/${file}`, "0".repeat(64)]); // no uploader
    const doc = cuid();
    await q(`INSERT INTO generated_document (id, type, verification_code_hash, verification_key_version, subject_type, subject_id, file_id, generated_by_id, updated_at) VALUES ($1, 'CERTIFICATE', $2, 1, 'Student', $3, $4, $5, now())`, [doc, "a".repeat(64), st, file, u]);
    const doc2 = cuid(); // a run document pointing at an OLD file: the document goes, the file stays
    await q(`INSERT INTO generated_document (id, type, verification_code_hash, verification_key_version, subject_type, subject_id, file_id, generated_by_id, updated_at) VALUES ($1, 'CERTIFICATE', $2, 1, 'Student', $3, $4, $5, now())`, [doc2, "b".repeat(64), st, oldFile, u]);
    const plan = await ledgerClosureSteps(db, ledger);
    expect(plan.planned).toMatchObject({ guardian: 1, stored_file: 1, generated_document: 2, student_guardian: 2 });
    expect(await plannedStorageKeys(db, plan)).toEqual([`k/${file}`]);
    await protectedCleanup(db, ledger, plan.steps);
    for (const [t, id] of [["guardian", newGuardian], ["stored_file", file], ["generated_document", doc], ["generated_document", doc2], ["student", st]] as const) expect(await exists(t, id), `${t}`).toBe(false);
    expect(await exists("guardian", oldGuardian)).toBe(true);
    expect(await exists("stored_file", oldFile)).toBe(true);
  });

  // KI-118 Stage 1c (2026-12-22): fee_invoice references student_enrollment by (student_id, academic_session_id), not by
  // its id. The planner followed only keys onto `id`, so such invoices were never planned and the enrollment delete
  // hit the RESTRICT key (the database refused; the transaction rolled back; nothing was deleted).
  async function enrolment(run: string, year: number, ledger: RunLedger) {
    const s1 = ledger.record("academic_session", await session(`${run} ${year}`, year))[0]!;
    const c1 = ledger.record("school_class", cuid())[0]!;
    const code = `K${randomBytes(3).toString("hex").toUpperCase()}`; // class code ≤ 10 characters
    await q(`INSERT INTO school_class (id, code, name, name_key, numeric_level, updated_at) VALUES ($1, $2, $2, $3, 1, now())`, [c1, code, code.toLowerCase()]);
    const sec = cuid();
    await q(`INSERT INTO section (id, academic_session_id, class_id, name, name_key, code, capacity, updated_at) VALUES ($1, $2, $3, 'A', 'a', $4, 40, now())`, [sec, s1, c1, `${code}-A`]);
    const st = ledger.record("student", await student(s1, `${run}-k`))[0]!;
    const enr = cuid();
    await q(`INSERT INTO student_enrollment (id, student_id, academic_session_id, section_id, enrolled_on, updated_at) VALUES ($1, $2, $3, $4, $5, now())`, [enr, st, s1, sec, `${year}-06-01`]);
    return { s1, st, enr };
  }
  const openingInvoice = async (st: string, s1: string, createdAt: string | null = null) => {
    const id = cuid();
    await q(
      `INSERT INTO fee_invoice (id, invoice_no, student_id, academic_session_id, kind, due_on, subtotal, total, status, updated_at, created_at)
       VALUES ($1, $2, $3, $4, 'OPENING_BALANCE', '2030-04-10', 100, 100, 'ISSUED', now(), COALESCE($5::timestamptz, now()))`,
      [id, `OB-${id}`.slice(0, 40), st, s1, createdAt],
    );
    return id;
  };

  it("reads foreign keys onto other columns than id (fee_invoice → student_enrollment by student and session)", async () => {
    const s = await readSchema(db);
    expect(s.keyEdges).toContainEqual({ child: "fee_invoice", cols: ["student_id", "academic_session_id"], parent: "student_enrollment", pcols: ["student_id", "academic_session_id"], notNull: true });
    // all five such keys in the schema are found
    expect(s.keyEdges.map((e) => e.child).sort()).toEqual(["certificate", "fee_invoice", "student_concession", "student_fee_charge", "student_transport"]);
  });

  it("plans an invoice linked to a run enrollment only by (student, session), deletes it before the enrollment", async () => {
    const run = newRun();
    const ledger = await RunLedger.begin(db, run, "unit-closure", dir);
    const { s1, st, enr } = await enrolment(run, 2006, ledger);
    const inv = await openingInvoice(st, s1); // created in the run, not in the ledger, no id link to any run row
    const plannedKeys = async (steps: { table: string; ids: readonly string[] }[]) => new Map(steps.map((x) => [x.table, new Set(x.ids)] as const));
    const { steps, planned } = await ledgerClosureSteps(db, ledger);
    expect(planned).toMatchObject({ fee_invoice: 1, student_enrollment: 1 });
    const at = (t: string) => steps.findIndex((x) => x.table === t);
    expect(at("fee_invoice")).toBeLessThan(at("student_enrollment"));
    expect(await outsideReferences(db, await plannedKeys(steps))).toEqual([]);
    await protectedCleanup(db, ledger, steps);
    for (const [t, id] of [["fee_invoice", inv], ["student_enrollment", enr], ["student", st], ["academic_session", s1]] as const) expect(await exists(t, id), t).toBe(false);
  });

  it("an invoice from BEFORE the run on a run enrollment is not planned, and the outside-reference check reports it (RESTRICT)", async () => {
    const run = newRun();
    const ledger = await RunLedger.begin(db, run, "unit-closure", dir);
    const { s1, st, enr } = await enrolment(run, 2007, ledger);
    const old = await openingInvoice(st, s1, LONG_AGO);
    const { steps, planned } = await ledgerClosureSteps(db, ledger);
    expect(planned.fee_invoice).toBeUndefined();
    const keys = new Map(steps.map((x) => [x.table, new Set(x.ids)] as const));
    expect(await outsideReferences(db, keys)).toEqual([{ child: "fee_invoice", columns: "student_id, academic_session_id", parent: "student_enrollment", onDelete: "RESTRICT", rows: 1 }]);
    await expect(protectedCleanup(db, ledger, steps)).rejects.toThrow();
    expect(await exists("fee_invoice", old)).toBe(true);
    expect(await exists("student_enrollment", enr)).toBe(true);
    await q(`DELETE FROM fee_invoice WHERE id = $1`, [old]); // unit fixture only
  });

  it("the outside-reference check also covers ordinary keys onto id (with their ON DELETE action)", async () => {
    const run = newRun();
    const ledger = await RunLedger.begin(db, run, "unit-closure", dir);
    const { s1, st } = await enrolment(run, 2008, ledger);
    const { steps } = await ledgerClosureSteps(db, ledger);
    const keys = new Map(steps.map((x) => [x.table, new Set(x.ids)] as const));
    // Pretend the student was planned but its enrollment was not: the enrollment is now "outside".
    keys.delete("student_enrollment");
    const out = await outsideReferences(db, keys);
    expect(out).toEqual(expect.arrayContaining([expect.objectContaining({ child: "student_enrollment", columns: "student_id", parent: "student", rows: 1 })]));
    await protectedCleanup(db, ledger, steps);
    expect(await exists("academic_session", s1)).toBe(false);
    expect(await exists("student", st)).toBe(false);
  });

  // KI-118 Stage 2 (2026-12-22): the fee suites pass `prismaRunner(prisma)` where `prisma` is the app's lazy Proxy
  // (get trap only). A Prisma-shaped client over PGlite, wrapped in the SAME Proxy shape as src/lib/db.ts.
  const prismaShaped = (x: { query: PGlite["query"] }) => ({
    $queryRaw: async <T,>(s: Prisma.Sql) => (await x.query(s.text, s.values as unknown[])).rows as T,
    $executeRaw: async (s: Prisma.Sql) => (await x.query(s.text, s.values as unknown[])).affectedRows ?? 0,
  });
  const appLikeClient = () => {
    const client = { ...prismaShaped(pg), $transaction: <T,>(fn: (tx: ReturnType<typeof prismaShaped>) => Promise<T>) => pg.transaction((tx) => fn(prismaShaped(tx))) };
    return new Proxy({} as typeof client, {
      get(_target, prop) {
        const value: unknown = Reflect.get(client, prop, client);
        return typeof value === "function" ? value.bind(client) : value;
      },
    });
  };
  async function paidInvoice(run: string, st: string, s1: string, ledger: RunLedger, createdAt: string | null = null) {
    const cat = cuid();
    const code = `F${randomBytes(3).toString("hex").toUpperCase()}`;
    await q(`INSERT INTO fee_category (id, code, name, name_key, updated_at) VALUES ($1, $2, $2, $3, now())`, [cat, code, code.toLowerCase()]);
    if (!createdAt) ledger.record("fee_category", cat);
    const inv = await openingInvoice(st, s1, createdAt);
    const item = cuid();
    await q(`INSERT INTO fee_invoice_item (id, invoice_id, category_id, kind, description, amount, paid_amount) VALUES ($1, $2, $3, 'OPENING_BALANCE', 'Opening balance', 100, 100)`, [item, inv, cat]);
    const pay = cuid();
    await q(
      `INSERT INTO fee_payment (id, receipt_no, student_id, amount, method, paid_on, idempotency_key, receipt_snapshot, updated_at, created_at)
       VALUES ($1, $2, $3, 100, 'CASH', '2030-04-11', $4, '{}'::jsonb, now(), COALESCE($5::timestamptz, now()))`,
      [pay, `R-${pay}`.slice(0, 40), st, `${run}-${pay}`.slice(0, 64), createdAt],
    );
    await q(`INSERT INTO fee_payment_allocation (payment_id, invoice_item_id, invoice_id, student_id, amount) VALUES ($1, $2, $3, $4, 100)`, [pay, item, inv, st]);
    return { cat, inv, item, pay };
  }
  const triggersEnabled = async () =>
    (await q<{ tgname: string; tgenabled: string }>(`SELECT tgname, tgenabled FROM pg_trigger WHERE tgname IN ('fee_payment_immutable', 'fee_payment_allocation_immutable') ORDER BY tgname`)).map((r) => `${r.tgname}:${r.tgenabled}`);
  const allocationExists = async (pay: string) => (await q<{ n: number }>(`SELECT count(*)::int AS n FROM fee_payment_allocation WHERE payment_id = $1`, [pay]))[0]!.n > 0;

  it("fee cleanup through the app-shaped Proxy client: a transaction-capable runner removes the run's receipt and allocation by exact id", async () => {
    const run = newRun();
    const client = appLikeClient();
    expect("$transaction" in client).toBe(false); // what the old check asked, and why it failed
    const runner = prismaRunner(client);
    expect(runner.transaction).toBeTypeOf("function");

    const ledger = await RunLedger.begin(runner, run, "unit-closure", dir);
    const { s1, st, enr } = await enrolment(run, 2009, ledger);
    const mine = await paidInvoice(run, st, s1, ledger);
    // A receipt that existed before the run, for a student from before the run: must stay.
    const oldSession = await session(`${run} old`, 1995, LONG_AGO);
    const oldStudent = await student(oldSession, `${run}-old`, LONG_AGO);
    const oldCode = `O${randomBytes(3).toString("hex").toUpperCase()}`;
    const oldClass = cuid();
    const oldSection = cuid();
    await q(`INSERT INTO school_class (id, code, name, name_key, numeric_level, updated_at) VALUES ($1, $2, $2, $3, 1, now())`, [oldClass, oldCode, oldCode.toLowerCase()]);
    await q(`INSERT INTO section (id, academic_session_id, class_id, name, name_key, code, capacity, updated_at) VALUES ($1, $2, $3, 'A', 'a', $4, 40, now())`, [oldSection, oldSession, oldClass, `${oldCode}-A`]);
    await q(`INSERT INTO student_enrollment (id, student_id, academic_session_id, section_id, enrolled_on, updated_at, created_at) VALUES ($1, $2, $3, $4, '1995-06-01', now(), $5::timestamptz)`, [cuid(), oldStudent, oldSession, oldSection, LONG_AGO]);
    const theirs = await paidInvoice(run, oldStudent, oldSession, ledger, LONG_AGO);

    const { steps, planned } = await ledgerClosureSteps(runner, ledger);
    expect(planned).toMatchObject({ fee_payment: 1, fee_payment_allocation: 1, fee_invoice_item: 1, fee_invoice: 1, student_enrollment: 1 });
    expect(steps.find((s) => s.table === "fee_payment")!.ids).toEqual([mine.pay]);
    await protectedCleanup(runner, ledger, steps);

    expect(await exists("fee_payment", mine.pay)).toBe(false);
    expect(await allocationExists(mine.pay)).toBe(false);
    for (const [t, id] of [["fee_invoice_item", mine.item], ["fee_invoice", mine.inv], ["fee_category", mine.cat], ["student_enrollment", enr], ["student", st], ["academic_session", s1]] as const) expect(await exists(t, id), t).toBe(false);
    // Older rows are untouched, and the receipt triggers are back on after the transaction.
    expect(await exists("fee_payment", theirs.pay)).toBe(true);
    expect(await allocationExists(theirs.pay)).toBe(true);
    expect(await exists("fee_invoice", theirs.inv)).toBe(true);
    expect(await triggersEnabled()).toEqual(["fee_payment_allocation_immutable:O", "fee_payment_immutable:O"]);
    expect(existsSync(join(dir, `unit-closure-${run}.json`))).toBe(false); // ledger finished cleanly
  });

  it("without a transaction-capable runner, fee cleanup refuses while planning: nothing is deleted and the receipt stays protected", async () => {
    const run = newRun();
    const noTx = runner(pg); // rows + exec only
    const ledger = await RunLedger.begin(noTx, run, "unit-closure", dir);
    const { s1, st, enr } = await enrolment(run, 2010, ledger);
    const mine = await paidInvoice(run, st, s1, ledger);
    await expect(ledgerClosureSteps(noTx, ledger)).rejects.toThrow(/needs a transaction-capable runner/);
    for (const [t, id] of [["fee_payment", mine.pay], ["fee_invoice", mine.inv], ["student_enrollment", enr], ["student", st], ["academic_session", s1]] as const) expect(await exists(t, id), t).toBe(true);
    expect(await allocationExists(mine.pay)).toBe(true);
    await expect(q(`DELETE FROM fee_payment WHERE id = $1`, [mine.pay])).rejects.toThrow(); // trigger still guards it
    // Unit fixture only: remove through the proper path so later tests start clean.
    const tx = prismaRunner(appLikeClient());
    await protectedCleanup(tx, ledger, (await ledgerClosureSteps(tx, ledger)).steps);
    expect(await exists("fee_payment", mine.pay)).toBe(false);
  });

  it("a row from before the run that references a run row is never planned: the cleanup stops and keeps the ledger", async () => {
    const run = newRun();
    const ledger = await RunLedger.begin(db, run, "unit-closure", dir);
    const dept = ledger.record("department", await master("department", "UCX"))[0]!;
    const desig = await master("designation", "UCXT", LONG_AGO);
    const old = await employee("UC-OLD", dept, desig, { createdAt: LONG_AGO }); // "created" before the run, in the run's department
    const { steps, planned } = await ledgerClosureSteps(db, ledger);
    expect(planned).toEqual({ department: 1 });
    await expect(protectedCleanup(db, ledger, steps)).rejects.toThrow();
    expect(await exists("employee", old)).toBe(true);
    expect(await exists("department", dept)).toBe(true);
    expect(JSON.parse(readFileSync(ledger.file, "utf8"))).toMatchObject({ status: "incomplete" });
    await q(`DELETE FROM employee WHERE id = $1`, [old]); // unit fixture only
  });

  it("with a Super Admin lock, role links and users are removed through the locked runner", async () => {
    const run = newRun();
    const ledger = await RunLedger.begin(db, run, "unit-closure", dir);
    const u = ledger.record("user", await user(`${run}-root`))[0]!;
    const calls: string[] = [];
    const locked: LockedRunner = async (fn) => {
      calls.push("locked");
      return fn(db);
    };
    const { steps } = await ledgerClosureSteps(db, ledger, { locked });
    await protectedCleanup(db, ledger, steps);
    expect(calls).toEqual(["locked", "locked"]); // user_role, then user
    expect(await exists("user", u)).toBe(false);
  });

  it("a ledger user whose username does not carry the run id fails the ownership proof: nothing deleted", async () => {
    const run = newRun();
    const ledger = await RunLedger.begin(db, run, "unit-closure", dir);
    const stranger = ledger.record("user", await user(`someone-else-${run}`))[0]!;
    const { steps } = await ledgerClosureSteps(db, ledger);
    await expect(protectedCleanup(db, ledger, steps)).rejects.toBeInstanceOf(CleanupStopped);
    expect(await exists("user", stranger)).toBe(true);
  });

  it("refuses a ledger that names a table a cleanup never touches", async () => {
    const run = newRun();
    const ledger = await RunLedger.begin(db, run, "unit-closure", dir);
    ledger.record("school_setting", "defaultxx");
    await expect(ledgerClosureSteps(db, ledger)).rejects.toThrow(/never touches/);
    expect(NEVER_PLANNED.has("audit_log")).toBe(true);
  });
});
