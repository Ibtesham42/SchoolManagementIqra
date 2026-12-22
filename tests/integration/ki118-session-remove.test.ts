import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { Prisma } from "@/generated/prisma/client";
import { integrationEnabled } from "../test-scope";
import { cleanupRun, retainedIds, type CleanupStep } from "./run-cleanup";
import { ledgerClosureSteps } from "./run-closure";
import { RunLedger, type SqlRunner } from "./run-ledger";

/**
 * KI-118 Stage 1c — removes EXACTLY the rows of the owner-approved Stage 1b manifest, and nothing else.
 * NOT RUN without owner approval of that manifest: needs KI118_REMOVE=1, KI118_MANIFEST (the file) and
 * KI118_MANIFEST_SHA256 (the hash the owner approved; the file must match it byte for byte), plus the integration gate
 * (the S-05 global setup proves the target is the Test branch).
 *
 * ONE transaction for everything (all-or-nothing):
 *   1. lockSuperAdminGuard first (rule 17: users and role links are removed);
 *   2. KI-125 rows read before anything;
 *   3. EVERY run is planned AGAIN, live, with the same planner as the dry run, before anything is deleted; each plan
 *      must equal the manifest's steps exactly (same tables, same order, same ids) — any difference stops everything;
 *   4. before the first delete: no planned id may be a KI-125 row, and NO row outside the manifest may reference a
 *      planned row through any foreign key (whatever its ON DELETE rule: a CASCADE or SET NULL would otherwise change
 *      rows outside the manifest silently; RESTRICT would fail anyway) — the dry run's check, repeated inside this
 *      transaction;
 *   5. per run: every step's ownership is re-proved, then deleted by exact id (`cleanupRun`); counts must equal the plan;
 *   6. after all runs, inside the same transaction: the KI-125 rows are all still there, the current session is
 *      untouched, and no leftover session remains — otherwise everything is rolled back.
 * audit_log, counters, settings and permissions are never touched (NEVER_PLANNED).
 */
const enabled = integrationEnabled();
const wanted = process.env.KI118_REMOVE === "1";

interface ManifestRun {
  run: string;
  startedAt: string;
  sessions: { id: string; name: string }[];
  steps: { table: string; action: "delete" | "clear"; ids: string[] }[];
}

const IDENT_RE = /^[a-z_][a-z0-9_]*$/;
const ident = (x: string) => {
  if (!IDENT_RE.test(x)) throw new Error(`unexpected identifier ${x}`);
  return Prisma.raw(`"${x}"`);
};

/**
 * Rows OUTSIDE the plan that reference a planned row through any foreign key whose parent column is `id` (single or
 * composite), with the key's ON DELETE rule. Same check as the Stage 1b dry run. Read-only.
 */
async function outsideReferences(db: SqlRunner, planned: Map<string, Set<string>>) {
  const fks = await db.rows<{ child: string; column: string; parent: string; del: string; child_has_id: boolean }>(Prisma.sql`
    SELECT cc.relname AS child, ca.attname AS column, pc.relname AS parent, k.confdeltype::text AS del,
           EXISTS (SELECT 1 FROM pg_attribute x WHERE x.attrelid = k.conrelid AND x.attname = 'id' AND NOT x.attisdropped) AS child_has_id
    FROM pg_constraint k
    JOIN pg_class cc ON cc.oid = k.conrelid
    JOIN pg_class pc ON pc.oid = k.confrelid
    CROSS JOIN LATERAL unnest(k.conkey, k.confkey) AS u(ck, pk)
    JOIN pg_attribute ca ON ca.attrelid = k.conrelid AND ca.attnum = u.ck
    JOIN pg_attribute pa ON pa.attrelid = k.confrelid AND pa.attnum = u.pk
    WHERE k.contype = 'f' AND pa.attname = 'id' AND cc.relnamespace = current_schema()::regnamespace`);
  const out: { child: string; column: string; parent: string; onDelete: string; rows: number }[] = [];
  for (const fk of fks) {
    const parents = [...(planned.get(fk.parent) ?? [])].filter((k) => !k.includes("\u0000"));
    if (!parents.length) continue;
    const mine = planned.get(fk.child);
    let n = 0;
    if (fk.child_has_id) {
      const rows = await db.rows<{ id: string }>(Prisma.sql`SELECT id FROM ${ident(fk.child)} WHERE ${ident(fk.column)} = ANY(${parents}::text[])`);
      n = rows.filter((r) => !mine?.has(r.id)).length;
    } else {
      const cols = (
        await db.rows<{ col: string }>(Prisma.sql`
          SELECT a.attname AS col FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY(i.indkey)
          WHERE i.indrelid = ${fk.child}::regclass AND i.indisprimary ORDER BY array_position(i.indkey::int2[], a.attnum)`)
      ).map((r) => r.col);
      if (!cols.length) throw new Error(`${fk.child} references planned rows and has no primary key; nothing removed`);
      const sel = Prisma.join(cols.map((c, i) => Prisma.sql`${ident(c)}::text AS ${Prisma.raw(`k${i}`)}`), ", ");
      const rows = await db.rows<Record<string, string>>(Prisma.sql`SELECT ${sel} FROM ${ident(fk.child)} WHERE ${ident(fk.column)} = ANY(${parents}::text[])`);
      n = rows.filter((r) => !mine?.has(cols.map((_, i) => r[`k${i}`]).join("\u0000"))).length;
    }
    if (n) out.push({ child: fk.child, column: fk.column, parent: fk.parent, onDelete: fk.del, rows: n });
  }
  return out;
}

const same = (a: readonly string[], b: readonly string[]) => a.length === b.length && [...a].sort().every((x, i) => x === [...b].sort()[i]);

describe.skipIf(!enabled)("KI-118 Stage 1c removal of the approved manifest", () => {
  it.skipIf(!wanted)("removes exactly the manifest's rows in one transaction", async () => {
    const file = process.env.KI118_MANIFEST;
    const approved = process.env.KI118_MANIFEST_SHA256;
    expect(file, "KI118_MANIFEST must name the approved manifest").toBeTruthy();
    expect(approved, "KI118_MANIFEST_SHA256 must be the approved hash").toMatch(/^[0-9a-f]{64}$/);
    const bytes = readFileSync(file!);
    expect(createHash("sha256").update(bytes).digest("hex"), "the manifest differs from the approved one").toBe(approved);
    const manifest = JSON.parse(bytes.toString("utf8")) as { verdict: string; runs: ManifestRun[]; summary: { sessions: number; rowsPlanned: number } };
    expect(manifest.verdict).toBe("READY_FOR_OWNER_REVIEW");
    expect(manifest.runs.every((r) => r.steps.every((s) => s.action === "delete"))).toBe(true); // no column clears in this manifest

    const { prisma } = await import("@/lib/db");
    const { lockSuperAdminGuard } = await import("@/modules/identity/super-admin-guard");
    const report = await prisma.$transaction(
      async (tx) => {
        await lockSuperAdminGuard(tx as never); // rule 17: first statement
        const db: SqlRunner = { rows: <T,>(q: Prisma.Sql) => tx.$queryRaw<T[]>(q), exec: (q: Prisma.Sql) => tx.$executeRaw(q) };
        // Everything already runs inside this one transaction (guard held): nested "transactions" reuse it.
        db.transaction = (fn) => fn(db);
        const locked = <T,>(fn: (t: SqlRunner) => Promise<T>) => fn(db);

        const retainedBefore = await retainedIds(db);
        const [cur] = await db.rows<{ id: string | null }>(Prisma.sql`SELECT current_academic_session_id AS id FROM school_setting LIMIT 1`);
        // 3. plan every run live and compare with the manifest — nothing is deleted in this loop.
        const plans: { run: string; steps: CleanupStep[] }[] = [];
        const planned = new Map<string, Set<string>>(); // table → ids (link tables: key values joined by NUL)
        for (const r of manifest.runs) {
          if (r.sessions.some((s) => s.id === cur?.id)) throw new Error(`run ${r.run}: names the current session; stopped`);
          const ledger = RunLedger.forReview(r.run, "ki118-remove", new Date(r.startedAt), { academic_session: r.sessions.map((s) => s.id) });
          const plan = await ledgerClosureSteps(db, ledger, { locked });
          const live = plan.steps.map((s) => ({ table: s.table, ids: [...new Set(s.ids)] }));
          if (live.length !== r.steps.length || live.some((s, i) => s.table !== r.steps[i]!.table || !same(s.ids, r.steps[i]!.ids))) {
            throw new Error(`run ${r.run}: the live plan differs from the approved manifest; nothing removed`);
          }
          for (const s of live) {
            const set = planned.get(s.table) ?? new Set<string>();
            for (const id of s.ids) set.add(id);
            planned.set(s.table, set);
          }
          plans.push({ run: r.run, steps: plan.steps as CleanupStep[] });
        }
        // 4. KI-125 and outside references, before the first delete.
        const hit = [...planned.entries()].filter(([, ids]) => [...ids].some((id) => retainedBefore.has(id))).map(([t]) => t);
        if (hit.length) throw new Error(`KI-125 rows in the plan (${hit.join(", ")}); nothing removed`);
        const outside = await outsideReferences(db, planned);
        if (outside.length) throw new Error(`rows outside the manifest reference planned rows (${outside.map((o) => `${o.rows} ${o.child}.${o.column} → ${o.parent}, ON DELETE ${o.onDelete}`).join("; ")}); nothing removed`);
        // 5. delete, run by run, ownership re-proved per step.
        const removed: Record<string, number> = {};
        for (const p of plans) {
          const out = await cleanupRun(p.run, p.steps);
          for (const [t, n] of Object.entries(out)) removed[t] = (removed[t] ?? 0) + n;
        }

        // Post-conditions, still inside the transaction.
        const retainedAfter = await retainedIds(db);
        if (retainedAfter.size !== retainedBefore.size || [...retainedBefore].some((id) => !retainedAfter.has(id))) throw new Error("a KI-125 row changed; rolled back");
        const leftover = await db.rows<{ n: number }>(Prisma.sql`SELECT count(*)::int AS n FROM academic_session WHERE id = ANY(${manifest.runs.flatMap((r) => r.sessions.map((s) => s.id))}::text[])`);
        if (Number(leftover[0]?.n) !== 0) throw new Error("a manifest session is still present; rolled back");
        const [still] = await db.rows<{ id: string | null }>(Prisma.sql`SELECT current_academic_session_id AS id FROM school_setting LIMIT 1`);
        if (still?.id !== cur?.id) throw new Error("the current session changed; rolled back");
        const total = Object.values(removed).reduce((a, b) => a + b, 0);
        if (total !== manifest.summary.rowsPlanned) throw new Error(`removed ${total}, manifest planned ${manifest.summary.rowsPlanned}; rolled back`);
        const [{ sessions }] = await db.rows<{ sessions: number }>(Prisma.sql`SELECT count(*)::int AS sessions FROM academic_session`);
        return { removed, total, sessionsLeft: Number(sessions), ki125Rows: retainedAfter.size };
      },
      { timeout: 1_800_000, maxWait: 30_000 },
    );
    const out = process.env.KI118_OUT;
    if (out) writeFileSync(out, JSON.stringify({ kind: "ki118-stage1c-result", at: new Date().toISOString(), manifestSha256: approved, ...report }, null, 1));
    console.log(`[ki118-remove] removed ${report.total} rows by exact id; ${report.sessionsLeft} academic session(s) left; KI-125 rows intact: ${report.ki125Rows}`);
  }, 3_600_000);
});
