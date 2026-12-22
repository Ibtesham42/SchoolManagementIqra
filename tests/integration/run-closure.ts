import { Prisma } from "@/generated/prisma/client";
import { hasCreatedAt, type CleanupStep, type LockedRunner } from "./run-cleanup";
import type { RunLedger, SqlRunner } from "./run-ledger";

/**
 * Integration-test cleanup remediation (exact-id policy, owner rule 2026-12-16; plan approved 2026-12-20).
 *
 * `ledgerClosureSteps` turns a run's ledger into the ordered exact-id cleanup plan, so a suite does not hand-list every
 * table its services write to. READ-ONLY until `protectedCleanup` executes the plan.
 *
 *   1. Roots: every id the suite recorded in its ledger.
 *   2. Closure: rows that reference a run-owned row through a FOREIGN KEY (read from pg_catalog) and — where the table
 *      has `created_at` — were created after the run started (database clock). A table without `created_at` is followed
 *      only through a NOT NULL foreign key (a part of its parent, e.g. an invoice item), never through an optional one.
 *      Repeated until nothing new is found.
 *   3. Order: children before parents (topological over the foreign keys between planned tables); rows of a
 *      self-referencing table leaf-first; a cycle between tables is broken by clearing a NULLABLE reference on the run's
 *      own rows first (e.g. user.employee_id), otherwise the plan is refused.
 *   4. Every step re-proves ownership before anything is deleted (`cleanupRun`): the ids exist, were created after the
 *      run started (where the table can tell), and are either in the ledger (users: also by their exact usernames) or
 *      still reference a planned run-owned row. Deletes are `id = ANY(<exact ids>)`, or exact primary-key pairs for
 *      tables without an id.
 *
 * Never planned: audit_log (append-only, S-07), shared counters (sequence_counter, rate_limit_bucket, usage_counter),
 * school_setting, permission. A row the closure did not plan that still references a run row makes the delete of that
 * run row fail, which stops the cleanup and keeps the ledger as "incomplete" for the owner (fail closed).
 */

/** Tables a cleanup never touches, whatever references them. */
export const NEVER_PLANNED = new Set(["audit_log", "sequence_counter", "rate_limit_bucket", "usage_counter", "school_setting", "permission", "_prisma_migrations"]);

/**
 * The only tables followed UPWARD (from a planned row to the row it points at), and only for rows created in this run:
 * - stored_file: a document's PDF or an attachment is created for the row that points at it;
 * - guardian: admission approval creates a student's guardians, linked through student_guardian / admission_guardian.
 * Nothing else is ever followed from child to parent (a run row pointing at a shared subject, role or class never makes
 * that row the run's). A guardian still linked to a student outside the run makes its delete fail: the cleanup stops.
 */
const UPWARD = new Set(["stored_file", "guardian"]);

/** Tables whose creation time is a column other than created_at (set to now() on insert, never changed). */
const CREATED_COLUMN: Record<string, string> = { attendance_period_lock: "locked_at" };
/** The column holding a row's creation time (database clock), or null when the table has none. */
async function createdColumn(db: SqlRunner, table: string): Promise<string | null> {
  if (CREATED_COLUMN[table]) return CREATED_COLUMN[table];
  return (await hasCreatedAt(db, table)) ? "created_at" : null;
}

/** Ordering a foreign key can't express: `student_fee_charge.source_ref` names a library fine without a foreign key. */
const EXTRA_BEFORE: [before: string, after: string][] = [["student_fee_charge", "library_fine"]];

const IDENT_RE = /^[a-z_][a-z0-9_]*$/;
function ident(name: string): Prisma.Sql {
  if (!IDENT_RE.test(name)) throw new Error(`run-closure: bad identifier "${name}"`);
  return Prisma.raw(`"${name}"`);
}

export interface FkEdge {
  child: string;
  column: string;
  parent: string;
  notNull: boolean;
}

interface KeyEdge {
  child: string;
  cols: string[];
  parent: string;
  pcols: string[];
  notNull: boolean;
}

interface Schema {
  /** Discovery edges: the foreign-key column that holds the parent's `id` (single-column or inside a composite key). */
  edges: FkEdge[];
  /** Every foreign key between two tables, for ordering (composite keys included; `notNull` false only when clearable). */
  order: FkEdge[];
  /**
   * Foreign keys that reference OTHER columns than the parent's `id` (KI-118 Stage 1c, 2026-12-22): e.g.
   * fee_invoice(student_id, academic_session_id) → student_enrollment(student_id, academic_session_id). Followed by
   * joining on every column pair, from planned parent ids.
   */
  keyEdges: KeyEdge[];
  /** Tables whose primary key is a single text `id`. */
  idTables: Set<string>;
  /** Primary-key columns of the other tables (two-column link tables, one-column extensions). */
  pk: Map<string, string[]>;
}

/**
 * Foreign keys and primary keys of the current schema. Read-only. A composite foreign key such as
 * (section_id, academic_session_id) → section(id, academic_session_id) yields the discovery edge section_id → section.
 */
export async function readSchema(db: SqlRunner): Promise<Schema> {
  const parts = await db.rows<{ oid: number; child: string; column: string; parent: string; pcol: string; not_null: boolean; n: number }>(Prisma.sql`
    SELECT k.oid::int AS oid, cc.relname AS child, ca.attname AS column, pc.relname AS parent, pa.attname AS pcol,
           ca.attnotnull AS not_null, cardinality(k.conkey)::int AS n
    FROM pg_constraint k
    JOIN pg_class cc ON cc.oid = k.conrelid
    JOIN pg_class pc ON pc.oid = k.confrelid
    CROSS JOIN LATERAL unnest(k.conkey, k.confkey) WITH ORDINALITY AS u(ck, pk, ord)
    JOIN pg_attribute ca ON ca.attrelid = k.conrelid AND ca.attnum = u.ck
    JOIN pg_attribute pa ON pa.attrelid = k.confrelid AND pa.attnum = u.pk
    WHERE k.contype = 'f' AND cc.relnamespace = current_schema()::regnamespace
    ORDER BY 2, k.oid, u.ord`);
  const edges: FkEdge[] = [];
  const order: FkEdge[] = [];
  const keyEdges: KeyEdge[] = [];
  const byConstraint = new Map<number, typeof parts>();
  for (const p of parts) byConstraint.set(p.oid, [...(byConstraint.get(p.oid) ?? []), p]);
  for (const cols of byConstraint.values()) {
    const idCol = cols.find((c) => c.pcol === "id");
    const any = cols[0]!;
    if (idCol) edges.push({ child: idCol.child, column: idCol.column, parent: idCol.parent, notNull: idCol.not_null });
    else keyEdges.push({ child: any.child, cols: cols.map((c) => c.column), parent: any.parent, pcols: cols.map((c) => c.pcol), notNull: cols.every((c) => c.not_null) });
    // Clearing a composite key's id column alone would break its other columns' meaning: only single-column keys are cut.
    order.push({ child: any.child, column: (idCol ?? any).column, parent: any.parent, notNull: any.n > 1 || cols.some((c) => c.not_null) });
  }
  edges.sort((a, b) => `${a.child}.${a.column}`.localeCompare(`${b.child}.${b.column}`));
  order.sort((a, b) => `${a.child}.${a.column}`.localeCompare(`${b.child}.${b.column}`));
  const pkRows = await db.rows<{ table: string; column: string; type: string }>(Prisma.sql`
    SELECT c.relname AS table, a.attname AS column, format_type(a.atttypid, a.atttypmod) AS type
    FROM pg_index i
    JOIN pg_class c ON c.oid = i.indrelid
    JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY(i.indkey)
    WHERE i.indisprimary AND c.relnamespace = current_schema()::regnamespace
    ORDER BY 1, array_position(i.indkey::int2[], a.attnum)`);
  const byTable = new Map<string, { column: string; type: string }[]>();
  for (const r of pkRows) byTable.set(r.table, [...(byTable.get(r.table) ?? []), { column: r.column, type: r.type }]);
  const idTables = new Set<string>();
  const pk = new Map<string, string[]>();
  for (const [table, cols] of byTable) {
    if (cols.length === 1 && cols[0]!.column === "id" && cols[0]!.type === "text") idTables.add(table);
    else pk.set(table, cols.map((c) => c.column));
  }
  keyEdges.sort((a, b) => `${a.child}.${a.cols.join(",")}`.localeCompare(`${b.child}.${b.cols.join(",")}`));
  return { edges, order, keyEdges, idTables, pk };
}

/** Planned rows of one table: ids (id tables) or exact primary-key tuples (link tables). */
interface Planned {
  ids: Set<string>;
  /** Link tables: key → primary-key values. */
  tuples: Map<string, string[]>;
  /** Foreign keys through which rows of this table were found: column → parent table. */
  via: Map<string, string>;
  /** Non-id foreign keys through which rows were found (joined on every column pair to a planned parent). */
  viaKey: KeyEdge[];
  /** UPWARD tables only: planned rows that point at these rows, as "child table" → referencing column. */
  refBy: Map<string, string>;
}

export interface ClosureOptions {
  /** Suites whose users include a Super Admin: role links and users are removed under the guard lock (rule 17). */
  locked?: LockedRunner;
  /** Extra tables this suite must never plan (in addition to NEVER_PLANNED). */
  exclude?: readonly string[];
  /**
   * Exact usernames of ledger users that cannot carry the run id (e.g. a username that must be a phone number). Compared
   * by equality, never as a pattern; every other ledger user must be named `${run}-…`.
   */
  extraUsernames?: readonly string[];
}

export interface ClosurePlan {
  steps: CleanupStep[];
  /** Rows per table the plan will remove (for the run log). */
  planned: Record<string, number>;
}

/**
 * The ordered exact-id cleanup plan for this run (see the file comment). Read-only. Throws (nothing deleted) when the
 * order can't be established.
 */
export async function ledgerClosureSteps(db: SqlRunner, ledger: RunLedger, opts: ClosureOptions = {}): Promise<ClosurePlan> {
  const schema = await readSchema(db);
  const never = new Set([...NEVER_PLANNED, ...(opts.exclude ?? [])]);
  const plan = new Map<string, Planned>();
  const get = (t: string) => {
    let p = plan.get(t);
    if (!p) plan.set(t, (p = { ids: new Set(), tuples: new Map(), via: new Map(), viaKey: [], refBy: new Map() }));
    return p;
  };
  const snapshot = ledger.snapshot().rows;
  for (const [table, ids] of Object.entries(snapshot)) {
    if (never.has(table)) throw new Error(`run-closure: the ledger names ${table}, which a cleanup never touches`);
    if (!schema.idTables.has(table)) throw new Error(`run-closure: ledger table ${table} has no text id column`);
    // A ledger row needs a second marker besides the ledger: its creation time (after the run started).
    if (ids.length && !(await createdColumn(db, table))) throw new Error(`run-closure: ledger table ${table} has no creation time to prove the run created its rows`);
    // A ledger row the suite already removed itself (inside a test) is simply not planned: it can't be left behind.
    const live = ids.length ? await db.rows<{ id: string }>(Prisma.sql`SELECT "id" FROM ${ident(table)} WHERE "id" = ANY(${ids}::text[])`) : [];
    for (const r of live) get(table).ids.add(r.id);
  }

  // ── 2. closure over the foreign keys, to a fixpoint.
  const seen = new Map<string, number>(); // edge key → parent ids already followed
  for (let changed = true; changed; ) {
    changed = false;
    for (const e of schema.edges) {
      if (never.has(e.child) || e.child === e.parent && !schema.idTables.has(e.child)) continue;
      const parents = [...(plan.get(e.parent)?.ids ?? [])];
      const key = `${e.child}.${e.column}`;
      if (parents.length === 0 || seen.get(key) === parents.length) continue;
      seen.set(key, parents.length);
      const created = await createdColumn(db, e.child);
      if (!created && !e.notNull) continue; // an optional reference proves nothing without a creation time
      const since = created ? Prisma.sql` AND ${ident(created)} >= ${ledger.startedAt}::timestamptz` : Prisma.empty;
      if (schema.idTables.has(e.child)) {
        const rows = await db.rows<{ id: string }>(Prisma.sql`SELECT "id" FROM ${ident(e.child)} WHERE ${ident(e.column)} = ANY(${parents}::text[])${since} ORDER BY "id"`);
        if (rows.length === 0) continue;
        const p = get(e.child);
        p.via.set(e.column, e.parent);
        for (const r of rows) if (!p.ids.has(r.id)) (p.ids.add(r.id), (changed = true));
      } else {
        const cols = schema.pk.get(e.child);
        if (!cols || cols.length < 1 || cols.length > 2) throw new Error(`run-closure: ${e.child} references run rows but has no one- or two-column primary key`);
        const second = cols[1] ? Prisma.sql`${ident(cols[1])}::text` : Prisma.sql`''`;
        const rows = await db.rows<{ a: string; b: string }>(Prisma.sql`SELECT ${ident(cols[0]!)}::text AS a, ${second} AS b FROM ${ident(e.child)} WHERE ${ident(e.column)} = ANY(${parents}::text[])${since}`);
        if (rows.length === 0) continue;
        const p = get(e.child);
        p.via.set(e.column, e.parent);
        for (const r of rows) p.tuples.set(`${r.a}\u0000${r.b}`, cols[1] ? [r.a, r.b] : [r.a]);
      }
    }
    // Non-id foreign keys: child rows joined on every column pair to a planned parent, created in this run.
    for (const e of schema.keyEdges) {
      if (never.has(e.child) || e.child === e.parent) continue;
      if (!schema.idTables.has(e.parent)) continue; // parents are found by id; a non-id parent is never planned by id
      const parents = [...(plan.get(e.parent)?.ids ?? [])];
      const key = `key:${e.child}.${e.cols.join(",")}`;
      if (parents.length === 0 || seen.get(key) === parents.length) continue;
      seen.set(key, parents.length);
      const created = await createdColumn(db, e.child);
      if (!created) throw new Error(`run-closure: ${e.child} references run rows through (${e.cols.join(", ")}) but has no creation time to prove the run created them; nothing planned`);
      if (!schema.idTables.has(e.child)) throw new Error(`run-closure: ${e.child} references run rows through (${e.cols.join(", ")}) but has no text id; nothing planned`);
      const rows = await db.rows<{ id: string }>(Prisma.sql`SELECT c."id" FROM ${ident(e.child)} c JOIN ${ident(e.parent)} p ON ${joinOn(e)} WHERE p."id" = ANY(${parents}::text[]) AND c.${ident(created)} >= ${ledger.startedAt}::timestamptz ORDER BY 1`);
      if (rows.length === 0) continue;
      const p = get(e.child);
      if (!p.viaKey.includes(e)) p.viaKey.push(e);
      for (const r of rows) if (!p.ids.has(r.id)) (p.ids.add(r.id), (changed = true));
    }
    // Files a planned row points to, created in this run (see UPWARD).
    for (const e of schema.edges) {
      if (!UPWARD.has(e.parent) || never.has(e.parent) || e.child === e.parent) continue;
      const cp = plan.get(e.child);
      let refs: string[];
      if (schema.idTables.has(e.child)) {
        const kids = [...(cp?.ids ?? [])];
        const key = `up:${e.child}.${e.column}`;
        if (kids.length === 0 || seen.get(key) === kids.length) continue;
        seen.set(key, kids.length);
        refs = (await db.rows<{ r: string }>(Prisma.sql`SELECT DISTINCT c.${ident(e.column)} AS r FROM ${ident(e.child)} c WHERE c."id" = ANY(${kids}::text[]) AND c.${ident(e.column)} IS NOT NULL`)).map((x) => x.r);
      } else {
        // A link table: the referenced id is one of its primary-key values.
        const pos = (schema.pk.get(e.child) ?? []).indexOf(e.column);
        if (pos === -1 || !cp?.tuples.size) continue;
        refs = [...new Set([...cp.tuples.values()].map((k) => k[pos]!))];
      }
      if (refs.length === 0) continue;
      const rows = await db.rows<{ id: string }>(Prisma.sql`SELECT "id" FROM ${ident(e.parent)} WHERE "id" = ANY(${refs}::text[]) AND "created_at" >= ${ledger.startedAt}::timestamptz ORDER BY 1`);
      if (rows.length === 0) continue;
      const p = get(e.parent);
      p.refBy.set(e.child, e.column);
      for (const r of rows) if (!p.ids.has(r.id)) (p.ids.add(r.id), (changed = true));
    }
  }

  // ── 3. order: children first. Dependencies between planned tables (child must go before parent).
  const tables = [...plan.keys()].filter((t) => plan.get(t)!.ids.size || plan.get(t)!.tuples.size);
  const inPlan = new Set(tables);
  const deps = schema.order.filter((e) => inPlan.has(e.child) && inPlan.has(e.parent) && e.child !== e.parent);
  const steps: CleanupStep[] = [];
  const clears: { table: string; column: string; parent: string }[] = [];
  let pending = deps.map((e) => ({ ...e }));
  const extra = EXTRA_BEFORE.filter(([a, b]) => inPlan.has(a) && inPlan.has(b));
  const order: string[] = [];
  const left = new Set(tables);
  while (left.size) {
    // A table can go when no table still left references it (and no EXTRA_BEFORE table is still left).
    const ready = [...left].filter((t) => !pending.some((e) => e.parent === t && left.has(e.child)) && !extra.some(([a, b]) => b === t && left.has(a))).sort();
    if (ready.length) {
      for (const t of ready) (order.push(t), left.delete(t));
      continue;
    }
    // A cycle: clear one NULLABLE reference on the run's own rows (only id tables can be updated by id).
    const cut = pending
      .filter((e) => left.has(e.child) && left.has(e.parent) && !e.notNull && schema.idTables.has(e.child))
      .sort((a, b) => `${a.child}.${a.column}`.localeCompare(`${b.child}.${b.column}`))[0];
    if (!cut) throw new Error(`run-closure: a foreign-key cycle between ${[...left].sort().join(", ")} has no nullable reference to clear; nothing planned`);
    clears.push({ table: cut.child, column: cut.column, parent: cut.parent });
    pending = pending.filter((e) => e !== cut);
  }

  const planned: Record<string, number> = {};
  for (const c of clears) {
    const p = plan.get(c.table)!;
    const parents = [...plan.get(c.parent)!.ids];
    const rows = await db.rows<{ id: string }>(Prisma.sql`SELECT "id" FROM ${ident(c.table)} WHERE "id" = ANY(${[...p.ids]}::text[]) AND ${ident(c.column)} = ANY(${parents}::text[]) ORDER BY "id"`);
    if (rows.length) steps.push(await clearStep(db, ledger, c.table, c.column, rows.map((r) => r.id), parents, p, plan, opts));
  }
  for (const t of order) {
    const p = plan.get(t)!;
    if (schema.idTables.has(t)) {
      for (const level of await selfLevels(db, schema, t, [...p.ids])) steps.push(await rowStep(db, ledger, t, level, p, plan, opts));
      planned[t] = p.ids.size;
    } else {
      steps.push(await tupleStep(db, ledger, t, schema.pk.get(t)!, [...p.tuples.values()], p, plan, opts));
      planned[t] = p.tuples.size;
    }
  }
  return { steps, planned };
}

/** Rows of a self-referencing table split leaf-first: a row goes only after every planned row that references it. */
async function selfLevels(db: SqlRunner, schema: Schema, table: string, ids: string[]): Promise<string[][]> {
  const selfCols = schema.edges.filter((e) => e.child === table && e.parent === table).map((e) => e.column);
  if (selfCols.length === 0 || ids.length < 2) return [ids.sort()];
  const refs = new Map<string, Set<string>>(); // id → planned ids it references
  for (const c of selfCols) {
    const rows = await db.rows<{ id: string; ref: string }>(Prisma.sql`SELECT "id", ${ident(c)} AS ref FROM ${ident(table)} WHERE "id" = ANY(${ids}::text[]) AND ${ident(c)} = ANY(${ids}::text[])`);
    for (const r of rows) refs.set(r.id, new Set([...(refs.get(r.id) ?? []), r.ref]));
  }
  const levels: string[][] = [];
  let left = new Set(ids);
  while (left.size) {
    const referenced = new Set([...left].flatMap((id) => [...(refs.get(id) ?? [])].filter((r) => r !== id && left.has(r))));
    const level = [...left].filter((id) => !referenced.has(id)).sort();
    if (level.length === 0) throw new Error(`run-closure: ${table} rows reference each other in a cycle; nothing planned`);
    levels.push(level);
    left = new Set([...left].filter((id) => !level.includes(id)));
  }
  return levels;
}

/** The ownership condition for rows of `table`: found through a planned parent, or (id tables) recorded in the ledger. */
async function proofSql(db: SqlRunner, ledger: RunLedger, table: string, p: Planned, plan: Map<string, Planned>, alias: Prisma.Sql, opts: ClosureOptions = {}): Promise<Prisma.Sql> {
  const alts: Prisma.Sql[] = [];
  for (const [column, parent] of p.via) {
    const parents = [...(plan.get(parent)?.ids ?? [])];
    if (parents.length) alts.push(Prisma.sql`${alias}${ident(column)} = ANY(${parents}::text[])`);
  }
  for (const e of p.viaKey) {
    const parents = [...(plan.get(e.parent)?.ids ?? [])];
    if (parents.length) alts.push(Prisma.sql`EXISTS (SELECT 1 FROM ${ident(e.parent)} p WHERE p."id" = ANY(${parents}::text[]) AND ${Prisma.join(e.cols.map((c, i) => Prisma.sql`p.${ident(e.pcols[i]!)} = ${alias}${ident(c)}`), " AND ")})`);
  }
  for (const [child, column] of p.refBy) {
    const cp = plan.get(child);
    const kids = [...(cp?.ids ?? [])];
    if (kids.length) alts.push(Prisma.sql`${alias}"id" IN (SELECT c.${ident(column)} FROM ${ident(child)} c WHERE c."id" = ANY(${kids}::text[]))`);
    else if (cp?.tuples.size) {
      // Link table: the row must still be linked to a planned key of that table (re-read, not taken from memory).
      const parentCols = [...cp.via.entries()];
      for (const [vcol, vparent] of parentCols) {
        if (vcol === column) continue;
        const ps = [...(plan.get(vparent)?.ids ?? [])];
        if (ps.length) alts.push(Prisma.sql`${alias}"id" IN (SELECT c.${ident(column)} FROM ${ident(child)} c WHERE c.${ident(vcol)} = ANY(${ps}::text[]))`);
      }
    }
  }
  const fromLedger = ledger.ids(table);
  if (fromLedger.length) {
    if (table === "user") {
      // A ledger user also carries the run id in its exact username (read back, compared by equality).
      const names = (await db.rows<{ username: string }>(Prisma.sql`SELECT "username" FROM "user" WHERE "id" = ANY(${fromLedger}::text[])`)).map((r) => r.username).filter((u) => u.startsWith(`${ledger.run}-`) || (opts.extraUsernames ?? []).includes(u));
      alts.push(Prisma.sql`(${alias}"id" = ANY(${fromLedger}::text[]) AND ${alias}"username" = ANY(${names}::text[]))`);
    } else alts.push(Prisma.sql`${alias}"id" = ANY(${fromLedger}::text[])`);
  }
  if (alts.length === 0) return Prisma.sql`FALSE`;
  const col = await createdColumn(db, table);
  const created = col ? Prisma.sql` AND ${alias}${ident(col)} >= ${ledger.startedAt}::timestamptz` : Prisma.empty;
  return Prisma.sql`(${Prisma.join(alts, " OR ")})${created}`;
}

const lockedTables = new Set(["user", "user_role"]);
/** Tables whose rows the schema guards against deletion; their run-owned rows are removed as the suites did before. */
function removalTx(table: string, db: SqlRunner, opts: ClosureOptions): LockedRunner {
  if (lockedTables.has(table) && opts.locked) return opts.locked;
  if (table === "student_fee_charge" || table === "fee_payment" || table === "fee_payment_allocation") {
    if (!db.transaction) throw new Error(`run-closure: removing ${table} rows needs a transaction-capable runner`);
    return db.transaction;
  }
  return (fn) => fn(db);
}
async function guardedDelete(table: string, tx: SqlRunner, del: Prisma.Sql): Promise<number> {
  if (table === "student_fee_charge") {
    // The library-charge delete guard allows a physical delete only with this transaction-local switch (test clean-up).
    await tx.rows(Prisma.sql`SELECT set_config('school_erp.allow_library_charge_delete', 'on', true) AS on`);
    return tx.exec(del);
  }
  if (table === "fee_payment" || table === "fee_payment_allocation") {
    // Receipts and allocations are immutable (triggers). Inside this one transaction only, as the fee suites always did.
    const trig = table === "fee_payment" ? "fee_payment_immutable" : "fee_payment_allocation_immutable";
    await tx.exec(Prisma.sql`ALTER TABLE ${ident(table)} DISABLE TRIGGER ${ident(trig)}`);
    const n = await tx.exec(del);
    await tx.exec(Prisma.sql`ALTER TABLE ${ident(table)} ENABLE TRIGGER ${ident(trig)}`);
    return n;
  }
  return tx.exec(del);
}

async function rowStep(db: SqlRunner, ledger: RunLedger, table: string, ids: string[], p: Planned, plan: Map<string, Planned>, opts: ClosureOptions): Promise<CleanupStep> {
  const t = ident(table);
  const run = removalTx(table, db, opts);
  return {
    table,
    ids,
    owned: async (list) => {
      const [r] = await db.rows<{ n: number }>(Prisma.sql`SELECT count(*)::int AS n FROM ${t} WHERE "id" = ANY(${list}::text[]) AND ${await proofSql(db, ledger, table, p, plan, Prisma.empty, opts)}`);
      return Number(r?.n ?? 0);
    },
    remove: (list) => run(async (tx) => ({ count: await guardedDelete(table, tx, Prisma.sql`DELETE FROM ${t} WHERE "id" = ANY(${list}::text[])`) })),
  };
}

async function clearStep(db: SqlRunner, ledger: RunLedger, table: string, column: string, ids: string[], parents: string[], p: Planned, plan: Map<string, Planned>, opts: ClosureOptions): Promise<CleanupStep> {
  const t = ident(table);
  const c = ident(column);
  const run = removalTx(table, db, opts);
  return {
    table: `${table}.${column} (cleared)`,
    ids,
    owned: async (list) => {
      const [r] = await db.rows<{ n: number }>(
        Prisma.sql`SELECT count(*)::int AS n FROM ${t} WHERE "id" = ANY(${list}::text[]) AND ${c} = ANY(${parents}::text[]) AND ${await proofSql(db, ledger, table, p, plan, Prisma.empty, opts)}`,
      );
      return Number(r?.n ?? 0);
    },
    remove: (list) => run(async (tx) => ({ count: await tx.exec(Prisma.sql`UPDATE ${t} SET ${c} = NULL WHERE "id" = ANY(${list}::text[])`) })),
  };
}

/**
 * A table without an id: a link table (two-column primary key, exact key pairs) or a one-to-one extension keyed by its
 * parent (one-column primary key, e.g. teacher_profile.employee_id, exact keys). Owned through a planned parent.
 */
async function tupleStep(db: SqlRunner, ledger: RunLedger, table: string, cols: string[], tuples: string[][], p: Planned, plan: Map<string, Planned>, opts: ClosureOptions): Promise<CleanupStep> {
  const t = ident(table);
  const run = removalTx(table, db, opts);
  if (cols.length === 1) {
    const k = ident(cols[0]!);
    return {
      table,
      ids: tuples.map((x) => x[0]!).sort(),
      owned: async (list) => {
        const [r] = await db.rows<{ n: number }>(Prisma.sql`SELECT count(*)::int AS n FROM ${t} l WHERE l.${k}::text = ANY(${list}::text[]) AND ${await proofSql(db, ledger, table, p, plan, Prisma.raw("l."), opts)}`);
        return Number(r?.n ?? 0);
      },
      remove: (list) => run(async (tx) => ({ count: await guardedDelete(table, tx, Prisma.sql`DELETE FROM ${t} WHERE ${k} = ANY(${list}::text[])`) })),
    };
  }
  const [c1, c2] = [cols[0]!, cols[1]!];
  const keys = tuples.map((k) => `${k[0]}\u0000${k[1]}`).sort();
  const split = (list: string[]) => [list.map((k) => k.split("\u0000")[0]!), list.map((k) => k.split("\u0000")[1]!)];
  return {
    table,
    ids: keys,
    owned: async (list) => {
      const [a, b] = split(list);
      const [r] = await db.rows<{ n: number }>(
        Prisma.sql`SELECT count(*)::int AS n FROM ${t} l WHERE (l.${ident(c1)}::text, l.${ident(c2)}::text) IN (SELECT * FROM unnest(${a}::text[], ${b}::text[])) AND ${await proofSql(db, ledger, table, p, plan, Prisma.raw("l."), opts)}`,
      );
      return Number(r?.n ?? 0);
    },
    remove: (list) => {
      const [a, b] = split(list);
      return run(async (tx) => ({ count: await guardedDelete(table, tx, Prisma.sql`DELETE FROM ${t} WHERE (${ident(c1)}, ${ident(c2)}) IN (SELECT * FROM unnest(${a}::text[], ${b}::text[]))`) }));
    },
  };
}

/**
 * Storage keys of the stored files a plan removes (read before the cleanup). A suite deletes those blobs from its
 * storage driver only AFTER the cleanup succeeded, so a stopped cleanup never leaves rows pointing at missing blobs.
 */
export async function plannedStorageKeys(db: SqlRunner, plan: ClosurePlan): Promise<string[]> {
  const ids = plan.steps.filter((s) => s.table === "stored_file").flatMap((s) => [...s.ids]);
  if (ids.length === 0) return [];
  return (await db.rows<{ k: string }>(Prisma.sql`SELECT "storage_key" AS k FROM "stored_file" WHERE "id" = ANY(${ids}::text[]) ORDER BY 1`)).map((r) => r.k);
}

/** `c.<col> = p.<pcol>` for every column pair of a foreign key. */
function joinOn(e: { cols: string[]; pcols: string[] }): Prisma.Sql {
  return Prisma.join(e.cols.map((c, i) => Prisma.sql`c.${ident(c)} = p.${ident(e.pcols[i]!)}`), " AND ");
}

export interface OutsideReference {
  child: string;
  columns: string;
  parent: string;
  onDelete: string;
  rows: number;
}

/**
 * Rows OUTSIDE a plan that reference a planned row through ANY foreign key — single-column, composite, or one that
 * references other columns than `id` — joined on every column pair, with the key's ON DELETE action. Read-only.
 * `planned`: table → keys (id tables: ids; other tables: primary-key values joined by NUL). Used by the KI-118 dry run
 * and by Stage 1c before its first delete (KI-118 Stage 1c, 2026-12-22: the earlier check followed only keys onto `id`).
 */
export async function outsideReferences(db: SqlRunner, planned: Map<string, Set<string>>): Promise<OutsideReference[]> {
  const schema = await readSchema(db);
  const fks = await db.rows<{ oid: number; child: string; parent: string; del: string; ccol: string; pcol: string }>(Prisma.sql`
    SELECT k.oid::int AS oid, cc.relname AS child, pc.relname AS parent, k.confdeltype::text AS del, ca.attname::text AS ccol, pa.attname::text AS pcol
    FROM pg_constraint k
    JOIN pg_class cc ON cc.oid = k.conrelid
    JOIN pg_class pc ON pc.oid = k.confrelid
    CROSS JOIN LATERAL unnest(k.conkey, k.confkey) WITH ORDINALITY AS u(ck, pk, ord)
    JOIN pg_attribute ca ON ca.attrelid = k.conrelid AND ca.attnum = u.ck
    JOIN pg_attribute pa ON pa.attrelid = k.confrelid AND pa.attnum = u.pk
    WHERE k.contype = 'f' AND cc.relnamespace = current_schema()::regnamespace
    ORDER BY k.oid, u.ord`);
  const byFk = new Map<number, { child: string; parent: string; del: string; cols: string[]; pcols: string[] }>();
  for (const r of fks) {
    const fk = byFk.get(r.oid) ?? { child: r.child, parent: r.parent, del: r.del, cols: [], pcols: [] };
    fk.cols.push(r.ccol);
    fk.pcols.push(r.pcol);
    byFk.set(r.oid, fk);
  }
  const ACTION: Record<string, string> = { a: "NO ACTION", r: "RESTRICT", c: "CASCADE", n: "SET NULL", d: "SET DEFAULT" };
  const out: OutsideReference[] = [];
  for (const fk of byFk.values()) {
    const parentKeys = planned.get(fk.parent);
    if (!parentKeys?.size) continue;
    if (!schema.idTables.has(fk.parent)) throw new Error(`outsideReferences: planned rows of ${fk.parent} (no text id) can't be checked; nothing removed`);
    const childKey = schema.idTables.has(fk.child) ? ["id"] : schema.pk.get(fk.child);
    if (!childKey?.length) throw new Error(`outsideReferences: ${fk.child} references planned rows and has no primary key; nothing removed`);
    const sel = Prisma.join(childKey.map((c, i) => Prisma.sql`c.${ident(c)}::text AS ${Prisma.raw(`k${i}`)}`), ", ");
    const rows = await db.rows<Record<string, string>>(Prisma.sql`SELECT DISTINCT ${sel} FROM ${ident(fk.child)} c JOIN ${ident(fk.parent)} p ON ${joinOn(fk)} WHERE p."id" = ANY(${[...parentKeys]}::text[])`);
    const mine = planned.get(fk.child);
    const n = rows.filter((r) => !mine?.has(childKey.map((_, i) => r[`k${i}`]).join("\u0000"))).length;
    if (n) out.push({ child: fk.child, columns: fk.cols.join(", "), parent: fk.parent, onDelete: ACTION[fk.del] ?? fk.del, rows: n });
  }
  return out;
}
