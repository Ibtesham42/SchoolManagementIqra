import { readFileSync, writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { Prisma } from "@/generated/prisma/client";
import { integrationEnabled } from "../test-scope";
import { retainedIds } from "./run-cleanup";
import { ledgerClosureSteps, NEVER_PLANNED, plannedStorageKeys } from "./run-closure";
import { prismaRunner, RunLedger, type SqlRunner } from "./run-ledger";

/**
 * KI-118 Stage 1b — READ-ONLY dry run of the exact-id removal of the 44 leftover synthetic academic sessions found by
 * the Stage 1a inventory (owner-approved 2026-12-22). NOTHING is deleted or changed: every database call runs inside a
 * transaction opened with SET TRANSACTION READ ONLY (asserted), and the review ledgers live in memory only.
 *
 * Opt-in only: KI118_DRYRUN=1 plus the integration gate (the S-05 global setup proves the target is the Test branch).
 * Input KI118_INVENTORY_FILE (the Stage 1a JSON), output KI118_OUT (the manifest for owner review).
 *
 *   1. Selection: every inventory session except the current one, re-read live. Each must still exist unchanged and
 *      belong to exactly one run, proven either by its `session.create` audit actor `<run>-root` or, for fixture rows
 *      written without the app, by a run-prefixed name `<run>-<year>`. Anything else stops the dry run.
 *   2. Per run (own read-only transaction): the same closure planner the suites use (`ledgerClosureSteps`), rooted at
 *      that run's sessions and limited to rows created at or after its first session — then every step's ownership
 *      proof is executed (`owned`), and must cover every planned id.
 *   3. Global checks: no KI-125 row; no row planned by two runs; every planned user carries a planned run id; no row
 *      outside the manifest references a planned row (any foreign key, with its ON DELETE action — a cascade or
 *      set-null would change rows outside the manifest); audit actors of planned rows are classified (same run /
 *      another planned run / anyone else = STOP).
 * Verdict READY_FOR_OWNER_REVIEW only when every check passes; otherwise STOP with the reasons.
 */
const enabled = integrationEnabled();
const wanted = process.env.KI118_DRYRUN === "1";

interface InvSession {
  id: string;
  name: string;
  start: string;
  createdAt: string;
  current: boolean;
  createdBy: string | null;
}
interface Step {
  table: string;
  action: "delete" | "clear";
  ids: string[];
}
interface RunPlan {
  run: string;
  startedAt: string;
  sessions: { id: string; name: string; start: string; provenBy: string }[];
  steps: Step[];
  planned: Record<string, number>;
  storageKeys: number;
  error?: string;
}

const RUN_ID = /^[a-z]{1,6}[0-9a-z]{6,14}$/;
const IDENT_RE = /^[a-z_][a-z0-9_]*$/;
const ident = (x: string) => {
  if (!IDENT_RE.test(x)) throw new Error(`unexpected identifier ${x}`);
  return Prisma.raw(`"${x}"`);
};

describe.skipIf(!enabled)("KI-118 Stage 1b read-only removal dry run", () => {
  it.skipIf(!wanted)("builds the exact-id manifest for the leftover sessions without writing", async () => {
    const inFile = process.env.KI118_INVENTORY_FILE;
    const out = process.env.KI118_OUT;
    expect(inFile, "KI118_INVENTORY_FILE must name the Stage 1a inventory").toBeTruthy();
    expect(out, "KI118_OUT must name the output file").toBeTruthy();
    const inventory = JSON.parse(readFileSync(inFile!, "utf8")) as { sessions: InvSession[] };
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

    const stops: string[] = [];

    // ── 1. selection, re-read live
    const selection = await readOnly(async (db) => {
      const live = await db.rows<{ id: string; name: string; start: string; created_at: Date }>(
        Prisma.sql`SELECT id, name, start_date::text AS start, created_at FROM academic_session WHERE id = ANY(${inventory.sessions.map((s) => s.id)}::text[])`,
      );
      const [cur] = await db.rows<{ id: string | null }>(Prisma.sql`SELECT current_academic_session_id AS id FROM school_setting LIMIT 1`);
      const creators = await db.rows<{ entity_id: string; actor: string | null }>(
        Prisma.sql`SELECT a.entity_id, u.username AS actor FROM audit_log a LEFT JOIN "user" u ON u.id = a.actor_id WHERE a.action = 'session.create' AND a.entity_id = ANY(${inventory.sessions.map((s) => s.id)}::text[])`,
      );
      const byRun = new Map<string, { id: string; name: string; start: string; createdAt: Date; provenBy: string }[]>();
      for (const s of inventory.sessions) {
        if (s.current) continue;
        const row = live.find((r) => r.id === s.id);
        if (!row) {
          stops.push(`session ${s.name} (${s.id}) no longer exists`);
          continue;
        }
        if (row.id === cur?.id) {
          stops.push(`session ${s.name} is now the current session`);
          continue;
        }
        if (row.name !== s.name || row.created_at.toISOString() !== s.createdAt) {
          stops.push(`session ${s.id} changed since the inventory`);
          continue;
        }
        const actors = creators.filter((c) => c.entity_id === s.id).map((c) => c.actor);
        let run: string | null = null;
        let provenBy = "";
        if (actors.length === 1 && actors[0] && /^([a-z0-9]+)-root$/.test(actors[0])) {
          run = actors[0].slice(0, -"-root".length);
          provenBy = `audit session.create by ${actors[0]}`;
        } else if (actors.length === 0) {
          const m = /^([a-z0-9]+)-(?:\d{4}|now)$/.exec(row.name);
          if (m) {
            run = m[1]!;
            provenBy = `run-prefixed name ${row.name} (fixture row, no audit)`;
          }
        }
        if (!run || !RUN_ID.test(run)) {
          stops.push(`session ${s.name} (${s.id}): ownership by a single test run is not proven`);
          continue;
        }
        const list = byRun.get(run) ?? [];
        list.push({ id: row.id, name: row.name, start: row.start, createdAt: row.created_at, provenBy });
        byRun.set(run, list);
      }
      return byRun;
    });
    const selected = [...selection.values()].reduce((n, l) => n + l.length, 0);
    if (selected !== 44) stops.push(`expected 44 leftover sessions, selected ${selected}`);

    // ── 2. per-run closure + ownership proofs
    const runs: RunPlan[] = [];
    for (const [run, sessions] of [...selection.entries()].sort(([a], [b]) => a.localeCompare(b))) {
      const startedAt = new Date(Math.min(...sessions.map((s) => s.createdAt.getTime())));
      const base: RunPlan = {
        run,
        startedAt: startedAt.toISOString(),
        sessions: sessions.map(({ id, name, start, provenBy }) => ({ id, name, start, provenBy })),
        steps: [],
        planned: {},
        storageKeys: 0,
      };
      try {
        await readOnly(async (db) => {
          const ledger = RunLedger.forReview(run, "ki118-dryrun", startedAt, { academic_session: sessions.map((s) => s.id) });
          const plan = await ledgerClosureSteps(db, ledger);
          for (const step of plan.steps) {
            const ids = [...new Set(step.ids)];
            const owned = await step.owned(ids);
            if (owned !== ids.length) stops.push(`run ${run}: ownership proof covers ${owned} of ${ids.length} planned ${step.table} rows`);
            const cleared = step.table.endsWith(" (cleared)");
            base.steps.push({ table: cleared ? step.table.replace(" (cleared)", "") : step.table, action: cleared ? "clear" : "delete", ids });
          }
          base.planned = plan.planned;
          base.storageKeys = (await plannedStorageKeys(db, plan)).length;
        });
      } catch (e) {
        base.error = e instanceof Error ? e.message.slice(0, 400) : "planning failed";
        stops.push(`run ${run}: ${base.error}`);
      }
      runs.push(base);
    }

    // ── 3. global checks
    const checks = await readOnly(async (db) => {
      // planned ids per table (delete steps; tuple tables carry their key values joined by NUL)
      const planned = new Map<string, Map<string, string>>(); // table → id/key → run
      const overlap: string[] = [];
      for (const r of runs)
        for (const s of r.steps.filter((x) => x.action === "delete"))
          for (const id of s.ids) {
            const m = planned.get(s.table) ?? new Map<string, string>();
            const prev = m.get(id);
            if (prev && prev !== r.run) overlap.push(`${s.table}:${prev}/${r.run}`);
            m.set(id, r.run);
            planned.set(s.table, m);
          }
      const runIds = new Set(runs.map((r) => r.run));
      // ids only (tuple keys of link tables hold a NUL separator and are never sent to the database)
      const allIds = [...planned.values()].flatMap((m) => [...m.keys()]).filter((k) => !k.includes("\u0000"));

      const retained = await retainedIds(db);
      const ki125 = allIds.filter((id) => retained.has(id));

      const userIds = [...(planned.get("user")?.keys() ?? [])];
      const users = userIds.length
        ? await db.rows<{ id: string; username: string; guardian_id: string | null; student_id: string | null; employee_id: string | null; guardian_phone: string | null }>(
            Prisma.sql`SELECT u.id, u.username, u.guardian_id, u.student_id, u.employee_id, g.phone AS guardian_phone FROM "user" u LEFT JOIN guardian g ON g.id = u.guardian_id WHERE u.id = ANY(${userIds}::text[])`,
          )
        : [];
      // Portal accounts can't carry the run id: a guardian's username is the guardian's phone, a student's is set by the
      // school. Such a user is accepted ONLY when it is linked to a guardian / student planned by the SAME run, and (guardian
      // accounts) its username is exactly that guardian's phone inside the test-only range 10xxxxxxxx (Indian mobiles start
      // with 6-9, so this can never be a real person's number). Staff-linked or unlinked users are never accepted this way.
      const SYNTHETIC_PHONE = /^10\d{8}$/;
      const portalProven = new Map<string, string>(); // user id → how it was proven
      const nonRunUsers: string[] = [];
      for (const u of users) {
        const run = planned.get("user")!.get(u.id)!;
        if (u.username.startsWith(`${run}-`)) continue;
        const gRun = u.guardian_id ? planned.get("guardian")?.get(u.guardian_id) : undefined;
        const sRun = u.student_id ? planned.get("student")?.get(u.student_id) : undefined;
        if (!u.employee_id && gRun === run && u.guardian_phone === u.username && SYNTHETIC_PHONE.test(u.username)) portalProven.set(u.id, "guardian portal account (synthetic 10x phone = username, guardian planned by the same run)");
        else if (!u.employee_id && !u.guardian_id && sRun === run) portalProven.set(u.id, "student portal account (student planned by the same run)");
        else nonRunUsers.push(`user ${u.id} (${u.employee_id ? "staff-linked" : u.guardian_id ? (gRun === run ? "guardian link, username/phone mismatch or not synthetic" : "guardian not planned by this run") : u.student_id ? "student not planned by this run" : "no person link"})`);
      }

      // foreign keys whose parent column is `id` (single or composite), with the ON DELETE action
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
      const pkCols = async (table: string) =>
        (
          await db.rows<{ col: string }>(Prisma.sql`
            SELECT a.attname AS col FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY(i.indkey)
            WHERE i.indrelid = ${table}::regclass AND i.indisprimary ORDER BY array_position(i.indkey::int2[], a.attnum)`)
        ).map((r) => r.col);
      const external: { child: string; column: string; parent: string; onDelete: string; rows: number }[] = [];
      for (const fk of fks) {
        const parents = [...(planned.get(fk.parent)?.keys() ?? [])];
        if (!parents.length) continue;
        const mine = planned.get(fk.child);
        let outside = 0;
        if (fk.child_has_id) {
          const rows = await db.rows<{ id: string }>(Prisma.sql`SELECT id FROM ${ident(fk.child)} WHERE ${ident(fk.column)} = ANY(${parents}::text[])`);
          outside = rows.filter((r) => !mine?.has(r.id)).length;
        } else {
          const cols = await pkCols(fk.child);
          if (!cols.length) {
            stops.push(`${fk.child} references planned ${fk.parent} rows and has no primary key`);
            continue;
          }
          const sel = Prisma.join(cols.map((c, i) => Prisma.sql`${ident(c)}::text AS ${Prisma.raw(`k${i}`)}`), ", ");
          const rows = await db.rows<Record<string, string>>(Prisma.sql`SELECT ${sel} FROM ${ident(fk.child)} WHERE ${ident(fk.column)} = ANY(${parents}::text[])`);
          // same encoding as run-closure tupleStep ids: "a" for one-column keys, "a\u0000b" for two-column keys
          outside = rows.filter((r) => !mine?.has(cols.map((_, i) => r[`k${i}`]).join("\u0000"))).length;
        }
        if (outside) external.push({ child: fk.child, column: fk.column, parent: fk.parent, onDelete: fk.del, rows: outside });
      }

      // audit actors of planned id rows
      const audit = allIds.length
        ? await db.rows<{ entity_id: string; actor: string | null }>(
            Prisma.sql`SELECT a.entity_id, u.username AS actor FROM audit_log a LEFT JOIN "user" u ON u.id = a.actor_id WHERE a.entity_id = ANY(${allIds}::text[]) AND a.actor_id IS NOT NULL`,
          )
        : [];
      const runOf = new Map<string, string>();
      for (const m of planned.values()) for (const [id, r] of m) runOf.set(id, r);
      const portalNameRun = new Map(users.filter((u) => portalProven.has(u.id)).map((u) => [u.username, planned.get("user")!.get(u.id)!]));
      const actorClass = { sameRun: 0, sameRunPortalAccount: 0, otherPlannedRun: 0, deletedAccount: 0, other: [] as string[] };
      for (const a of audit) {
        if (!a.actor) actorClass.deletedAccount++;
        else if (a.actor.startsWith(`${runOf.get(a.entity_id)}-`)) actorClass.sameRun++;
        else if (portalNameRun.get(a.actor) === runOf.get(a.entity_id)) actorClass.sameRunPortalAccount++;
        else if ([...runIds].some((r) => a.actor!.startsWith(`${r}-`))) actorClass.otherPlannedRun++;
        else actorClass.other.push(a.actor);
      }
      const portalKinds: Record<string, number> = {};
      for (const v of portalProven.values()) portalKinds[v] = (portalKinds[v] ?? 0) + 1;
      return { ki125, overlap, nonRunUsers, portalKinds, external, actorClass, totalIds: allIds.length };
    });

    if (checks.ki125.length) stops.push(`${checks.ki125.length} KI-125 row(s) in the plan`);
    if (checks.overlap.length) stops.push(`${checks.overlap.length} row(s) planned by two runs`);
    if (checks.nonRunUsers.length) stops.push(`${checks.nonRunUsers.length} planned user(s) not proven to be this run's: ${checks.nonRunUsers.slice(0, 5).join("; ")}`);
    for (const x of checks.external) stops.push(`${x.rows} ${x.child}.${x.column} row(s) outside the manifest reference planned ${x.parent} rows (ON DELETE ${x.onDelete})`);
    if (checks.actorClass.other.length) stops.push(`${checks.actorClass.other.length} audit entr(ies) on planned rows by accounts that are not planned test runs (${[...new Set(checks.actorClass.other)].slice(0, 5).join(", ")})`);
    if (NEVER_PLANNED.size === 0) stops.push("NEVER_PLANNED is empty");

    const totals: Record<string, number> = {};
    for (const r of runs) for (const [t, n] of Object.entries(r.planned)) totals[t] = (totals[t] ?? 0) + n;
    const clears = runs.flatMap((r) => r.steps.filter((s) => s.action === "clear").map((s) => ({ run: r.run, table: s.table, rows: s.ids.length })));
    const manifest = {
      kind: "ki118-stage1b-manifest",
      at: new Date().toISOString(),
      verdict: stops.length ? "STOP" : "READY_FOR_OWNER_REVIEW",
      stops,
      summary: {
        runs: runs.length,
        sessions: selected,
        rowsPlanned: Object.values(totals).reduce((a, b) => a + b, 0),
        perTable: Object.fromEntries(Object.entries(totals).sort(([a], [b]) => a.localeCompare(b))),
        nullableReferencesCleared: clears,
        storageKeys: runs.reduce((n, r) => n + r.storageKeys, 0),
        portalAccountsProven: checks.portalKinds,
        auditActorsOnPlannedRows: { ...checks.actorClass, other: checks.actorClass.other.length },
        externalReferences: checks.external,
        neverTouched: [...NEVER_PLANNED].sort(),
      },
      runs,
    };
    writeFileSync(out!, JSON.stringify(manifest, null, 1));
    console.log(`[ki118-dryrun] verdict ${manifest.verdict}; ${runs.length} runs, ${selected} sessions, ${manifest.summary.rowsPlanned} rows planned; ${stops.length} stop reason(s)`);
    for (const s of stops.slice(0, 30)) console.log(`[ki118-dryrun] STOP: ${s}`);
  }, 3_600_000);
});
