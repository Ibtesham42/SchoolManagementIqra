import { readFileSync, writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { Prisma } from "@/generated/prisma/client";
import { integrationEnabled } from "../test-scope";

/**
 * KI-120 — owner-APPROVED cleanup (2026-12-16) of the 207 rows listed in docs/KI120_DELETION_MANIFEST.md, Test only.
 * Never part of a normal integration run: needs KI120_DELETE=1 as well as the integration gate; the S-05 global setup
 * proves the target is the allow-listed Test branch before any test runs.
 *
 * The ids come from the approved document itself (§7), not from a fresh search. In ONE transaction:
 *   1. the connection must be writable, on the primary (not a replica), with no read-only default;
 *   2. the scope is re-derived with the dry run's queries and must equal the approved ids exactly;
 *   3. no row outside the manifest may reference a manifest row through ANY foreign key (so no CASCADE or
 *      SET NULL can reach outside data);
 *   4. DELETEs in the approved order, each pinned to the ids and checked against the approved count;
 *   5. none of the ids remain; audit rows, sequence counters and payments are unchanged.
 * Any failed check throws, and the whole transaction rolls back.
 */
const enabled = integrationEnabled();
const deleteApproved = process.env.KI120_DELETE === "1";

const ORDER = ["certificate", "generated_document", "stored_file", "fee_invoice_item", "fee_invoice", "fee_structure_item", "fee_structure", "fee_installment", "fee_category", "student_enrollment", "student", "section", "school_class", "academic_session", "session", "user_role", "user", "role_permission", "role"] as const;
type Table = (typeof ORDER)[number];
const PAIR_TABLES = { user_role: ["user_id", "role_id"], role_permission: ["role_id", "permission_id"] } as const;

/** §7 of the approved manifest: "### <table> (<n>)" followed by rows whose first cell is the backticked id. */
function approvedIds(): Record<Table, string[]> {
  const md = readFileSync(new URL("../../docs/KI120_DELETION_MANIFEST.md", import.meta.url), "utf8");
  const body = md.slice(md.indexOf("## 7. Every record"));
  const out = {} as Record<Table, string[]>;
  for (const block of body.split(/^### /m).slice(1)) {
    const m = /^([a-z_]+) \((\d+)\)/.exec(block);
    if (!m) throw new Error("unreadable manifest section");
    const ids = [...block.matchAll(/^\| `([^`]+)` \|/gm)].map((x) => x[1]);
    if (ids.length !== Number(m[2])) throw new Error(`manifest ${m[1]}: ${ids.length} ids, heading says ${m[2]}`);
    out[m[1] as Table] = ids;
  }
  return out;
}

describe.skipIf(!enabled)("KI-120 approved cleanup (Test only)", () => {
  it.skipIf(!deleteApproved)("deletes exactly the 207 approved rows", async () => {
    const approved = approvedIds();
    expect(Object.keys(approved).sort()).toEqual([...ORDER].sort());
    expect(ORDER.reduce((n, t) => n + approved[t].length, 0)).toBe(207);

    const { prisma } = await import("@/lib/db");
    const report = await prisma.$transaction(
      async (tx) => {
        const q = <T>(sql: Prisma.Sql) => tx.$queryRaw<T[]>(sql);
        const ident = (x: string) => {
          if (!/^[a-z_][a-z0-9_]*$/.test(x)) throw new Error(`unexpected identifier ${x}`);
          return Prisma.raw(`"${x}"`);
        };
        const fail = (msg: string): never => {
          throw new Error(`KI-120 cleanup refused: ${msg}`);
        };

        // 1. Writable primary, no read-only default.
        const [mode] = await q<{ ro: string; dro: string; rec: boolean }>(Prisma.sql`SELECT current_setting('transaction_read_only') AS ro, current_setting('default_transaction_read_only') AS dro, pg_is_in_recovery() AS rec`);
        if (mode.ro !== "off" || mode.dro !== "off" || mode.rec) fail(`connection not a writable primary (${JSON.stringify(mode)})`);

        // 2. Re-derive the scope (same queries as ki120-dry-run) and compare with the approved ids.
        const sessions = await q<{ id: string; name: string }>(Prisma.sql`SELECT id, name FROM academic_session WHERE name ~ '^ct[0-9a-z]{6,10}-[0-9]{4}$'`);
        if (sessions.length !== 1 || sessions[0].id !== approved.academic_session[0]) fail(`expected exactly the approved leftover session, found ${sessions.length}`);
        const s = sessions[0];
        const run = s.name.split("-")[0];
        const ids = (rows: { id: string }[]) => rows.map((r) => r.id);
        const sections = await q<{ id: string; class_id: string }>(Prisma.sql`SELECT id, class_id FROM section WHERE academic_session_id = ${s.id}`);
        const classes = await q<{ id: string; code: string }>(Prisma.sql`SELECT id, code FROM school_class WHERE id = ANY(${[...new Set(sections.map((x) => x.class_id))]})`);
        const tag = classes[0]?.code.replace(/C9$/, "") ?? fail("no class");
        const students = ids(await q<{ id: string }>(Prisma.sql`SELECT id FROM student WHERE admitted_session_id = ${s.id} OR student_code LIKE ${tag} || '-CS-%'`));
        const certs = await q<{ id: string; document_id: string | null }>(Prisma.sql`SELECT id, document_id FROM certificate WHERE student_id = ANY(${students}) OR academic_session_id = ${s.id}`);
        const docs = await q<{ id: string; file_id: string | null }>(Prisma.sql`SELECT id, file_id FROM generated_document WHERE id = ANY(${certs.map((c) => c.document_id).filter((x): x is string => !!x)}) OR (subject_type = 'Student' AND subject_id = ANY(${students}))`);
        const invoices = ids(await q<{ id: string }>(Prisma.sql`SELECT id FROM fee_invoice WHERE academic_session_id = ${s.id} OR student_id = ANY(${students})`));
        const users = ids(await q<{ id: string }>(Prisma.sql`SELECT id FROM "user" WHERE username LIKE ${run} || '-%'`));
        const roles = ids(await q<{ id: string }>(Prisma.sql`SELECT id FROM role WHERE key = ${`${run.toUpperCase()}_ISSUER`}`));
        const charges = await q<{ n: bigint }>(Prisma.sql`SELECT count(*) AS n FROM student_fee_charge WHERE academic_session_id = ${s.id} OR student_id = ANY(${students})`);
        if (Number(charges[0].n) !== 0) fail("student_fee_charge rows appeared since the dry run");
        const derived: Record<Table, string[]> = {
          academic_session: [s.id],
          section: ids(sections),
          school_class: ids(classes),
          student: students,
          student_enrollment: ids(await q<{ id: string }>(Prisma.sql`SELECT id FROM student_enrollment WHERE academic_session_id = ${s.id} OR student_id = ANY(${students})`)),
          certificate: ids(certs),
          generated_document: ids(docs),
          stored_file: ids(await q<{ id: string }>(Prisma.sql`SELECT id FROM stored_file WHERE id = ANY(${docs.map((d) => d.file_id).filter((x): x is string => !!x)})`)),
          fee_category: ids(await q<{ id: string }>(Prisma.sql`SELECT id FROM fee_category WHERE code = ${`${tag}TUI`}`)),
          fee_installment: ids(await q<{ id: string }>(Prisma.sql`SELECT id FROM fee_installment WHERE academic_session_id = ${s.id}`)),
          fee_structure: ids(await q<{ id: string }>(Prisma.sql`SELECT id FROM fee_structure WHERE academic_session_id = ${s.id}`)),
          fee_structure_item: ids(await q<{ id: string }>(Prisma.sql`SELECT id FROM fee_structure_item WHERE academic_session_id = ${s.id}`)),
          fee_invoice: invoices,
          fee_invoice_item: ids(await q<{ id: string }>(Prisma.sql`SELECT id FROM fee_invoice_item WHERE invoice_id = ANY(${invoices})`)),
          user: users,
          role: roles,
          session: ids(await q<{ id: string }>(Prisma.sql`SELECT id FROM session WHERE user_id = ANY(${users})`)),
          user_role: ids(await q<{ id: string }>(Prisma.sql`SELECT user_id || ':' || role_id AS id FROM user_role WHERE user_id = ANY(${users}) OR role_id = ANY(${roles})`)),
          role_permission: ids(await q<{ id: string }>(Prisma.sql`SELECT role_id || ':' || permission_id AS id FROM role_permission WHERE role_id = ANY(${roles})`)),
        };
        for (const t of ORDER) {
          const a = [...approved[t]].sort().join(",");
          const d = [...derived[t]].sort().join(",");
          if (a !== d) fail(`scope of ${t} differs from the approved manifest (${approved[t].length} approved, ${derived[t].length} now)`);
        }

        // 3. No foreign key from outside the manifest may point at a manifest row.
        const fks = await q<{ name: string; child: string; parent: string; child_cols: string[]; parent_cols: string[] }>(Prisma.sql`SELECT c.conname::text AS name, ch.relname::text AS child, pa.relname::text AS parent,
                ARRAY(SELECT a.attname FROM unnest(c.conkey) WITH ORDINALITY k(n, o) JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.n ORDER BY k.o)::text[] AS child_cols,
                ARRAY(SELECT a.attname FROM unnest(c.confkey) WITH ORDINALITY k(n, o) JOIN pg_attribute a ON a.attrelid = c.confrelid AND a.attnum = k.n ORDER BY k.o)::text[] AS parent_cols
           FROM pg_constraint c JOIN pg_class ch ON ch.oid = c.conrelid JOIN pg_class pa ON pa.oid = c.confrelid
          WHERE c.contype = 'f' AND pa.relname = ANY(${[...ORDER]})`);
        const childKey = (t: string) => (t in PAIR_TABLES ? Prisma.sql`ch.${ident(PAIR_TABLES[t as keyof typeof PAIR_TABLES][0])} || ':' || ch.${ident(PAIR_TABLES[t as keyof typeof PAIR_TABLES][1])}` : Prisma.sql`ch.id`);
        const hasId = new Set((await q<{ t: string }>(Prisma.sql`SELECT table_name::text AS t FROM information_schema.columns WHERE table_schema = current_schema() AND column_name = 'id'`)).map((r) => r.t));
        for (const f of fks) {
          const parentIds = approved[f.parent as Table];
          if (!parentIds?.length) continue;
          const childInOrder = (ORDER as readonly string[]).includes(f.child);
          // A child table outside the manifest (any key shape, e.g. student_guardian): every referencing row is outside.
          if (childInOrder && !hasId.has(f.child) && !(f.child in PAIR_TABLES)) fail(`cannot check ${f.name}: manifest table without id`);
          const inManifest = childInOrder ? approved[f.child as Table] : [];
          const cc = Prisma.join(f.child_cols.map((c) => Prisma.sql`ch.${ident(c)}`));
          const pc = Prisma.join(f.parent_cols.map((c) => Prisma.sql`p.${ident(c)}`));
          const [{ n }] = await q<{ n: bigint }>(Prisma.sql`SELECT count(*) AS n FROM ${ident(f.child)} ch WHERE (${cc}) IN (SELECT ${pc} FROM ${ident(f.parent)} p WHERE p.id = ANY(${parentIds})) ${childInOrder ? Prisma.sql`AND NOT (${childKey(f.child)} = ANY(${inManifest}))` : Prisma.empty}`);
          if (Number(n) !== 0) fail(`${f.name}: ${Number(n)} row(s) outside the manifest reference it`);
        }

        // Kept rows, before.
        const allIds = ORDER.flatMap((t) => approved[t]);
        const kept = async () => {
          const [a] = await q<{ by_actor: bigint; by_entity: bigint }>(Prisma.sql`SELECT count(*) FILTER (WHERE actor_id = ANY(${approved.user})) AS by_actor, count(*) FILTER (WHERE entity_id = ANY(${allIds})) AS by_entity FROM audit_log WHERE actor_id = ANY(${approved.user}) OR entity_id = ANY(${allIds})`);
          const counters = await q<{ key: string; value: number }>(Prisma.sql`SELECT key, value FROM sequence_counter ORDER BY key`);
          const [p] = await q<{ n: bigint }>(Prisma.sql`SELECT count(*) AS n FROM fee_payment`);
          const [st] = await q<{ cur: string | null }>(Prisma.sql`SELECT current_academic_session_id AS cur FROM school_setting WHERE id = 'default'`);
          return { auditByActor: Number(a.by_actor), auditByEntity: Number(a.by_entity), counters: JSON.stringify(counters), payments: Number(p.n), currentSession: st?.cur ?? null };
        };
        const before = await kept();
        if (before.currentSession === s.id) fail("the leftover session is the school's current session");

        // 4. Deletes in the approved order, each checked against the approved count.
        const deleted: Record<string, number> = {};
        const del = async (t: Table, n: number, sql: Prisma.Sql) => {
          const got = await tx.$executeRaw(sql);
          deleted[t] = (deleted[t] ?? 0) + got;
          if (got !== n) fail(`${t}: deleted ${got}, expected ${n}`);
        };
        const dupIds = ids(await q<{ id: string }>(Prisma.sql`SELECT id FROM certificate WHERE id = ANY(${approved.certificate}) AND duplicate_of_id IS NOT NULL`));
        if (dupIds.length !== 1) fail(`expected 1 duplicate certificate, found ${dupIds.length}`);
        await del("certificate", 1, Prisma.sql`DELETE FROM certificate WHERE id = ANY(${dupIds})`);
        await del("certificate", approved.certificate.length - 1, Prisma.sql`DELETE FROM certificate WHERE id = ANY(${approved.certificate.filter((i) => !dupIds.includes(i))})`);
        for (const t of ORDER.slice(1)) {
          if (t in PAIR_TABLES) {
            const [c1, c2] = PAIR_TABLES[t as keyof typeof PAIR_TABLES];
            const a = approved[t].map((k) => k.split(":")[0]);
            const b = approved[t].map((k) => k.split(":")[1]);
            await del(t, approved[t].length, Prisma.sql`DELETE FROM ${ident(t)} WHERE (${ident(c1)}, ${ident(c2)}) IN (SELECT * FROM unnest(${a}::text[], ${b}::text[]))`);
          } else {
            await del(t, approved[t].length, Prisma.sql`DELETE FROM ${ident(t)} WHERE id = ANY(${approved[t]})`);
          }
        }

        // 5. Nothing left; kept rows unchanged.
        for (const t of ORDER) {
          const [{ n }] = await q<{ n: bigint }>(t in PAIR_TABLES ? Prisma.sql`SELECT count(*) AS n FROM ${ident(t)} ch WHERE ${childKey(t)} = ANY(${approved[t]})` : Prisma.sql`SELECT count(*) AS n FROM ${ident(t)} WHERE id = ANY(${approved[t]})`);
          if (Number(n) !== 0) fail(`${t}: ${Number(n)} approved row(s) still present`);
        }
        const after = await kept();
        if (JSON.stringify(before) !== JSON.stringify(after)) fail(`kept rows changed: ${JSON.stringify({ before, after })}`);

        return { mode, deleted, total: Object.values(deleted).reduce((a, b) => a + b, 0), kept: { ...after, counters: JSON.parse(after.counters).filter((c: { key: string }) => c.key.startsWith("cert_")) } };
      },
      { timeout: 300_000, maxWait: 30_000 },
    );
    if (process.env.KI120_OUT) writeFileSync(process.env.KI120_OUT, JSON.stringify(report, null, 1));
    expect(report.total).toBe(207);
  }, 400_000);
});
