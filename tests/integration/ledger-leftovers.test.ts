import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { describe, expect, it } from "vitest";
import { Prisma } from "@/generated/prisma/client";
import { integrationEnabled } from "../test-scope";
import { cleanupRun, retainedIds, type CleanupStep } from "./run-cleanup";
import { ledgerClosureSteps, outsideReferences, plannedStorageKeys } from "./run-closure";
import { LEDGER_DIR, listLedgerFiles, prismaRunner, RunLedger, type SqlRunner } from "./run-ledger";

/**
 * Removal of integration runs whose cleanup did not finish (ledger files left with status "open" / "incomplete").
 * Owner rule: a later run never deletes another run's rows; leftovers are removed only through a manifest the owner
 * approves. Both parts are opt-in and need the integration gate (the S-05 global setup proves the target is Test).
 *
 * LEDGER_LEFTOVER_DRYRUN=1 — READ ONLY (every query inside SET TRANSACTION READ ONLY, asserted). For each ledger file in
 *   LEDGER_LEFTOVER_DIR (default LEDGER_DIR): keep the ledger ids that still exist, plan the run's rows with the same
 *   closure the suites use (from the run's own start time), and execute every step's ownership proof. Then: no KI-125
 *   row, no row planned by two runs, no row outside the manifest referencing a planned row (any foreign key), and a
 *   report of users named `<run>-…` that the ledger did not record (reported only, never planned). Writes
 *   LEDGER_LEFTOVER_OUT with verdict READY_FOR_OWNER_REVIEW or STOP.
 *
 * LEDGER_LEFTOVER_REMOVE=1 + LEDGER_LEFTOVER_MANIFEST + LEDGER_LEFTOVER_MANIFEST_SHA256 — one transaction, Super Admin
 *   guard first (rule 17): re-plan every run live (must equal the manifest), KI-125 and outside-reference checks before
 *   the first delete, exact-id removal run by run with ownership re-proved, post-checks (KI-125 unchanged, total equals
 *   the manifest) — any failure rolls everything back. After the commit, the removed runs' ledger files are moved to a
 *   `removed-<date>` sub-folder (kept as evidence, no longer listed as leftovers).
 */
const enabled = integrationEnabled();
const wantDry = process.env.LEDGER_LEFTOVER_DRYRUN === "1";
const wantRemove = process.env.LEDGER_LEFTOVER_REMOVE === "1";
const dir = process.env.LEDGER_LEFTOVER_DIR || LEDGER_DIR;

interface Step {
  table: string;
  action: "delete" | "clear";
  ids: string[];
}
interface RunPlan {
  file: string;
  run: string;
  suite: string;
  startedAt: string;
  roots: Record<string, string[]>;
  missing: Record<string, number>;
  steps: Step[];
  planned: Record<string, number>;
  storageKeys: number;
  unrecordedUsers: number;
  error?: string;
}
interface Manifest {
  kind: "ledger-leftovers-manifest";
  verdict: "READY_FOR_OWNER_REVIEW" | "STOP";
  runs: RunPlan[];
  stops: string[];
  summary: { ledgers: number; rowsPlanned: number; byTable: Record<string, number> };
}

const same = (a: readonly string[], b: readonly string[]) => a.length === b.length && [...a].sort().every((x, i) => x === [...b].sort()[i]);
const IDENT_RE = /^[a-z_][a-z0-9_]*$/;
const ident = (x: string) => {
  if (!IDENT_RE.test(x)) throw new Error(`unexpected identifier ${x}`);
  return Prisma.raw(`"${x}"`);
};
/** Ledger ids that still exist (a suite may have deleted some of its own rows during its tests). */
async function existing(db: SqlRunner, table: string, ids: string[]): Promise<string[]> {
  const rows = await db.rows<{ id: string }>(Prisma.sql`SELECT "id" FROM ${ident(table)} WHERE "id" = ANY(${ids}::text[])`);
  return rows.map((r) => r.id);
}
const asSteps = (steps: readonly { table: string; action?: string; ids: readonly string[] }[]): Step[] =>
  steps.map((s) => ({ table: s.table, action: s.action === "clear" ? "clear" : "delete", ids: [...new Set(s.ids)] }));
const addPlanned = (into: Map<string, Set<string>>, steps: readonly Step[]) => {
  for (const s of steps) {
    const set = into.get(s.table) ?? new Set<string>();
    for (const id of s.ids) set.add(id);
    into.set(s.table, set);
  }
};

describe.skipIf(!enabled)("integration leftover ledgers (owner-approved removal only)", () => {
  it.skipIf(!wantDry)("dry run: builds the exact-id manifest for leftover ledgers without writing", async () => {
    const out = process.env.LEDGER_LEFTOVER_OUT;
    expect(out, "LEDGER_LEFTOVER_OUT must name the output file").toBeTruthy();
    const files = listLedgerFiles(dir);
    const unreadable = files.filter((f) => !f.ledger).map((f) => `${basename(f.file)}: ${f.error}`);
    const { prisma } = await import("@/lib/db");
    const readOnly = <T,>(fn: (db: SqlRunner) => Promise<T>) =>
      prisma.$transaction(
        async (tx) => {
          await tx.$executeRaw`SET TRANSACTION READ ONLY`;
          const [{ ro }] = await tx.$queryRaw<{ ro: string }[]>`SELECT current_setting('transaction_read_only') AS ro`;
          if (ro !== "on") throw new Error("transaction is not read-only; stopping");
          return fn(prismaRunner(tx));
        },
        { timeout: 900_000, maxWait: 30_000 },
      );

    const runs: RunPlan[] = [];
    for (const f of files) {
      if (!f.ledger) continue;
      const l = f.ledger;
      const plan: RunPlan = { file: basename(f.file), run: l.run, suite: l.suite, startedAt: l.startedAt, roots: {}, missing: {}, steps: [], planned: {}, storageKeys: 0, unrecordedUsers: 0 };
      try {
        await readOnly(async (db) => {
          for (const [table, ids] of Object.entries(l.rows)) {
            if (!ids.length) continue;
            const live = await existing(db, table, ids);
            if (live.length) plan.roots[table] = live;
            if (live.length !== ids.length) plan.missing[table] = ids.length - live.length;
          }
          const ledger = RunLedger.forReview(l.run, l.suite, new Date(l.startedAt), plan.roots);
          const locked = <T,>(fn: (t: SqlRunner) => Promise<T>) => fn(db);
          const closure = await ledgerClosureSteps(db, ledger, { locked });
          for (const s of closure.steps) {
            const ids = [...new Set(s.ids)];
            if (!ids.length) continue;
            const n = await s.owned(ids);
            if (n !== ids.length) throw new Error(`${s.table}: ${ids.length - n} of ${ids.length} planned row(s) fail the ownership proof`);
          }
          plan.steps = asSteps(closure.steps).filter((s) => s.ids.length);
          plan.planned = Object.fromEntries(plan.steps.map((s) => [s.table, s.ids.length]));
          plan.storageKeys = (await plannedStorageKeys(db, closure)).length;
          // Users named after this run but not in its ledger: reported for the owner, never planned or deleted here.
          const recorded = plan.roots.user ?? [];
          const [{ n }] = await db.rows<{ n: number }>(
            Prisma.sql`SELECT count(*)::int AS n FROM "user" WHERE left("username", ${l.run.length + 1}) = ${`${l.run}-`} AND NOT ("id" = ANY(${recorded}::text[]))`,
          );
          plan.unrecordedUsers = Number(n);
        });
      } catch (e) {
        plan.error = e instanceof Error ? e.message : String(e);
      }
      runs.push(plan);
    }

    const stops: string[] = [...unreadable.map((u) => `unreadable ledger ${u}`)];
    for (const r of runs) {
      if (r.error) stops.push(`${r.file}: ${r.error}`);
      if (r.unrecordedUsers) stops.push(`${r.file}: ${r.unrecordedUsers} user(s) named "${r.run}-…" are not in the ledger (decide separately)`);
      if (r.steps.some((s) => s.action !== "delete")) stops.push(`${r.file}: plan contains column clears (review separately)`);
    }
    const planned = new Map<string, Set<string>>();
    const seen = new Map<string, string>();
    for (const r of runs) {
      for (const s of r.steps)
        for (const id of s.ids) {
          const key = `${s.table}:${id}`;
          const other = seen.get(key);
          if (other && other !== r.run) stops.push(`${s.table} ${id} is planned by runs ${other} and ${r.run}`);
          seen.set(key, r.run);
        }
      addPlanned(planned, r.steps);
    }
    const checks = await readOnly(async (db) => ({ retained: await retainedIds(db), outside: await outsideReferences(db, planned) }));
    const ki125 = [...planned.entries()].filter(([, ids]) => [...ids].some((id) => checks.retained.has(id))).map(([t]) => t);
    if (ki125.length) stops.push(`KI-125 rows in the plan (${ki125.join(", ")})`);
    for (const o of checks.outside) stops.push(`${o.rows} row(s) outside the manifest: ${o.child}(${o.columns}) → ${o.parent}, ON DELETE ${o.onDelete}`);

    const byTable: Record<string, number> = {};
    for (const [t, ids] of planned) byTable[t] = ids.size;
    const manifest: Manifest = {
      kind: "ledger-leftovers-manifest",
      verdict: stops.length ? "STOP" : "READY_FOR_OWNER_REVIEW",
      runs,
      stops,
      summary: { ledgers: runs.length, rowsPlanned: Object.values(byTable).reduce((a, b) => a + b, 0), byTable },
    };
    writeFileSync(out!, JSON.stringify(manifest, null, 1));
    const sha = createHash("sha256").update(readFileSync(out!)).digest("hex");
    console.log(`[ledger-leftovers] ${manifest.verdict}: ${runs.length} ledger(s), ${manifest.summary.rowsPlanned} row(s); stops ${stops.length}; sha256 ${sha}`);
    for (const s of stops) console.log(`[ledger-leftovers] STOP: ${s}`);
  }, 3_600_000);

  it.skipIf(!wantRemove)("removal: deletes exactly the approved manifest's rows in one transaction", async () => {
    const file = process.env.LEDGER_LEFTOVER_MANIFEST;
    const approved = process.env.LEDGER_LEFTOVER_MANIFEST_SHA256;
    expect(file, "LEDGER_LEFTOVER_MANIFEST must name the approved manifest").toBeTruthy();
    expect(approved, "LEDGER_LEFTOVER_MANIFEST_SHA256 must be the approved hash").toMatch(/^[0-9a-f]{64}$/);
    const bytes = readFileSync(file!);
    expect(createHash("sha256").update(bytes).digest("hex"), "the manifest differs from the approved one").toBe(approved);
    const manifest = JSON.parse(bytes.toString("utf8")) as Manifest;
    expect(manifest.kind).toBe("ledger-leftovers-manifest");
    expect(manifest.verdict).toBe("READY_FOR_OWNER_REVIEW");
    expect(manifest.runs.every((r) => !r.error && r.steps.every((s) => s.action === "delete"))).toBe(true);

    const { prisma } = await import("@/lib/db");
    const { lockSuperAdminGuard } = await import("@/modules/identity/super-admin-guard");
    const report = await prisma.$transaction(
      async (tx) => {
        await lockSuperAdminGuard(tx as never); // rule 17: first statement
        const db: SqlRunner = { rows: <T,>(q: Prisma.Sql) => tx.$queryRaw<T[]>(q), exec: (q: Prisma.Sql) => tx.$executeRaw(q) };
        db.transaction = (fn) => fn(db); // already inside the one transaction
        const locked = <T,>(fn: (t: SqlRunner) => Promise<T>) => fn(db);
        const retainedBefore = await retainedIds(db);

        const plans: { run: string; steps: CleanupStep[] }[] = [];
        const planned = new Map<string, Set<string>>();
        for (const r of manifest.runs) {
          const ledger = RunLedger.forReview(r.run, r.suite, new Date(r.startedAt), r.roots);
          const closure = await ledgerClosureSteps(db, ledger, { locked });
          const live = asSteps(closure.steps).filter((s) => s.ids.length);
          if (live.length !== r.steps.length || live.some((s, i) => s.table !== r.steps[i]!.table || !same(s.ids, r.steps[i]!.ids))) {
            throw new Error(`run ${r.run}: the live plan differs from the approved manifest; nothing removed`);
          }
          addPlanned(planned, live);
          plans.push({ run: r.run, steps: closure.steps as CleanupStep[] });
        }
        const hit = [...planned.entries()].filter(([, ids]) => [...ids].some((id) => retainedBefore.has(id))).map(([t]) => t);
        if (hit.length) throw new Error(`KI-125 rows in the plan (${hit.join(", ")}); nothing removed`);
        const outside = await outsideReferences(db, planned);
        if (outside.length) throw new Error(`rows outside the manifest reference planned rows (${outside.map((o) => `${o.rows} ${o.child}(${o.columns}) → ${o.parent}`).join("; ")}); nothing removed`);

        const removed: Record<string, number> = {};
        for (const p of plans) {
          const got = await cleanupRun(p.run, p.steps);
          for (const [t, n] of Object.entries(got)) removed[t] = (removed[t] ?? 0) + n;
        }
        const retainedAfter = await retainedIds(db);
        if (retainedAfter.size !== retainedBefore.size || [...retainedBefore].some((id) => !retainedAfter.has(id))) throw new Error("a KI-125 row changed; rolled back");
        const total = Object.values(removed).reduce((a, b) => a + b, 0);
        if (total !== manifest.summary.rowsPlanned) throw new Error(`removed ${total}, manifest planned ${manifest.summary.rowsPlanned}; rolled back`);
        for (const [t, n] of Object.entries(manifest.summary.byTable)) if ((removed[t] ?? 0) !== n) throw new Error(`${t}: removed ${removed[t] ?? 0}, manifest ${n}; rolled back`);
        return { removed, total, ki125Rows: retainedAfter.size };
      },
      { timeout: 1_800_000, maxWait: 30_000 },
    );

    // Committed. Keep the removed runs' ledgers as evidence, out of the leftover list.
    const archive = join(dir, `removed-${new Date().toISOString().slice(0, 10)}`);
    mkdirSync(archive, { recursive: true });
    for (const r of manifest.runs) {
      const from = join(dir, r.file);
      if (existsSync(from)) renameSync(from, join(archive, r.file));
    }
    const out = process.env.LEDGER_LEFTOVER_RESULT;
    if (out) writeFileSync(out, JSON.stringify({ kind: "ledger-leftovers-result", at: new Date().toISOString(), manifestSha256: approved, ...report }, null, 1));
    console.log(`[ledger-leftovers] removed ${report.total} rows by exact id; KI-125 rows intact: ${report.ki125Rows}; ledgers archived in ${archive}`);
  }, 3_600_000);
});
