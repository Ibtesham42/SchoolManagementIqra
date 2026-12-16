import { writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { Prisma } from "@/generated/prisma/client";
import { integrationEnabled } from "../test-scope";

/**
 * KI-120 — READ-ONLY dry run (owner request 2026-12-16). Never part of a normal integration run: it needs
 * KI120_DRY_RUN=1 as well as the integration gate, and the S-05 global setup proves the target is the Test branch.
 *
 * Everything runs in ONE transaction opened with SET TRANSACTION READ ONLY, so Postgres itself refuses any write.
 * It finds what crashed `certificates-m2` runs left behind (fixture names come from that suite: users `<run>-*`,
 * role `<RUN>_ISSUER`, session `<run>-<year>`, class `<TAG>C9` named `<run> nine`, students `<TAG>-CS-<n>`,
 * fee category `<TAG>TUI`), builds the deletion manifest, walks EVERY foreign key in pg_catalog that points at a
 * manifest row, and reports references from rows outside the manifest. The report goes to KI120_OUT (JSON).
 */
const enabled = integrationEnabled();
/** Owner-requested dry run only: never part of a normal `test:integration` run. */
const dryRun = process.env.KI120_DRY_RUN === "1";

type Row = Record<string, unknown>;
type Fk = { name: string; child: string; parent: string; childCols: string[]; parentCols: string[]; onDelete: string };
const ACTION: Record<string, string> = { a: "NO ACTION", r: "RESTRICT", c: "CASCADE", n: "SET NULL", d: "SET DEFAULT" };

describe.skipIf(!enabled)("KI-120 read-only dry run", () => {
  it.skipIf(!dryRun)("builds the manifest without writing", async () => {
    const { prisma } = await import("@/lib/db");
    const report = await prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`SET TRANSACTION READ ONLY`;
        const q = <T = Row>(sql: Prisma.Sql) => tx.$queryRaw<T[]>(sql);
        /** Table / column names come from pg_catalog / this file only; anything else is refused before use. */
        const ident = (x: string) => {
          if (!/^[a-z_][a-z0-9_]*$/.test(x)) throw new Error(`unexpected identifier ${x}`);
          return Prisma.raw(`"${x}"`);
        };
        const [{ ro }] = await q<{ ro: string }>(Prisma.sql`SELECT current_setting('transaction_read_only') AS ro`);
        const [{ db }] = await q<{ db: string }>(Prisma.sql`SELECT current_database() AS db`);

        // 1. Candidate runs: every academic session shaped like a certificates-m2 session.
        const sessions = await q<{ id: string; name: string; created_at: Date }>(Prisma.sql`SELECT id, name, created_at FROM academic_session WHERE name ~ '^ct[0-9a-z]{6,10}-[0-9]{4}$' ORDER BY created_at`);
        const runs = [];
        const manifest: Record<string, Set<string>> = {};
        const add = (t: string, ids: string[]) => ids.forEach((i) => (manifest[t] ??= new Set()).add(i));
        for (const s of sessions) {
          const run = s.name.split("-")[0];
          const runStartedAt = new Date(parseInt(run.slice(2), 36));
          const ids = (rows: { id: string }[]) => rows.map((r) => r.id);
          const sections = await q<{ id: string; class_id: string; code: string }>(Prisma.sql`SELECT id, class_id, code FROM section WHERE academic_session_id = ${s.id}`);
          const classIds = [...new Set(sections.map((x) => x.class_id))];
          const classes = await q<{ id: string; code: string; name: string }>(Prisma.sql`SELECT id, code, name FROM school_class WHERE id = ANY(${classIds})`);
          const tag = classes[0]?.code.replace(/C9$/, "") ?? null;
          const students = await q<{ id: string; student_code: string; admitted_session_id: string }>(Prisma.sql`SELECT id, student_code, admitted_session_id FROM student WHERE admitted_session_id = ${s.id} OR (${tag}::text IS NOT NULL AND student_code LIKE ${tag} || '-CS-%')`);
          const studentIds = ids(students);
          const enrollments = await q<{ id: string; student_id: string }>(Prisma.sql`SELECT id, student_id FROM student_enrollment WHERE academic_session_id = ${s.id} OR student_id = ANY(${studentIds})`);
          const certs = await q<{ id: string; type: string; copy_kind: string; status: string; serial_no: string | null; duplicate_of_id: string | null; document_id: string | null; student_id: string; created_at: Date; issued_at: Date | null }>(Prisma.sql`SELECT id, type, copy_kind, status, serial_no, duplicate_of_id, document_id, student_id, created_at, issued_at FROM certificate WHERE student_id = ANY(${studentIds}) OR academic_session_id = ${s.id} ORDER BY created_at`);
          const docIds = certs.map((c) => c.document_id).filter((x): x is string => !!x);
          const docs = await q<{ id: string; file_id: string | null; type: string; subject_id: string; revoked_at: Date | null }>(Prisma.sql`SELECT id, file_id, type, subject_id, revoked_at FROM generated_document WHERE id = ANY(${docIds}) OR (subject_type = 'Student' AND subject_id = ANY(${studentIds}))`);
          const fileIds = docs.map((d) => d.file_id).filter((x): x is string => !!x);
          const files = await q<{ id: string }>(Prisma.sql`SELECT id FROM stored_file WHERE id = ANY(${fileIds})`);
          const feeCategories = tag ? await q<{ id: string; code: string; name: string }>(Prisma.sql`SELECT id, code, name FROM fee_category WHERE code = ${`${tag}TUI`}`) : [];
          const installments = await q<{ id: string }>(Prisma.sql`SELECT id FROM fee_installment WHERE academic_session_id = ${s.id}`);
          const structures = await q<{ id: string }>(Prisma.sql`SELECT id FROM fee_structure WHERE academic_session_id = ${s.id}`);
          const structureItems = await q<{ id: string }>(Prisma.sql`SELECT id FROM fee_structure_item WHERE academic_session_id = ${s.id}`);
          const charges = await q<{ id: string }>(Prisma.sql`SELECT id FROM student_fee_charge WHERE academic_session_id = ${s.id} OR student_id = ANY(${studentIds})`);
          const invoices = await q<{ id: string; status: string }>(Prisma.sql`SELECT id, status::text FROM fee_invoice WHERE academic_session_id = ${s.id} OR student_id = ANY(${studentIds})`);
          const invoiceIds = ids(invoices);
          const invoiceItems = await q<{ id: string }>(Prisma.sql`SELECT id FROM fee_invoice_item WHERE invoice_id = ANY(${invoiceIds})`);
          const users = await q<{ id: string; username: string; created_at: Date }>(Prisma.sql`SELECT id, username, created_at FROM "user" WHERE username LIKE ${run} || '-%'`);
          const roles = await q<{ id: string; key: string }>(Prisma.sql`SELECT id, key FROM role WHERE key = ${`${run.toUpperCase()}_ISSUER`}`);

          add("academic_session", [s.id]);
          add("section", ids(sections));
          add("school_class", ids(classes));
          add("student", studentIds);
          add("student_enrollment", ids(enrollments));
          add("certificate", ids(certs));
          add("generated_document", ids(docs));
          add("stored_file", ids(files));
          add("fee_category", ids(feeCategories));
          add("fee_installment", ids(installments));
          add("fee_structure", ids(structures));
          add("fee_structure_item", ids(structureItems));
          add("student_fee_charge", ids(charges));
          add("fee_invoice", ids(invoices));
          add("fee_invoice_item", ids(invoiceItems));
          add("user", ids(users));
          add("role", ids(roles));

          runs.push({
            run,
            tag,
            runStartedAt,
            session: s,
            classes,
            sections,
            students: students.length,
            studentsOutsideSession: students.filter((x) => x.admitted_session_id !== s.id).map((x) => x.student_code),
            studentsOffPattern: students.filter((x) => !tag || !x.student_code.startsWith(`${tag}-CS-`)).map((x) => x.student_code),
            enrollments: enrollments.length,
            certificates: certs,
            documents: docs,
            storedFiles: files.length,
            feeCategories,
            invoices,
            users: users.map((u) => u.username),
            roles,
          });
        }

        // 2. Evidence: creation-time window of every manifest row vs the run's own start timestamp.
        const created: Record<string, { n: number; min: Date | null; max: Date | null }> = {};
        const withCreated = new Set((await q<{ t: string }>(Prisma.sql`SELECT table_name::text AS t FROM information_schema.columns WHERE table_schema = current_schema() AND column_name = 'created_at'`)).map((r) => r.t));
        for (const [t, set] of Object.entries(manifest)) {
          const col = withCreated.has(t) ? Prisma.raw("created_at") : Prisma.raw("NULL::timestamptz");
          const [r] = await q<{ n: bigint; min: Date | null; max: Date | null }>(Prisma.sql`SELECT count(*) AS n, min(${col}) AS min, max(${col}) AS max FROM ${ident(t)} WHERE id = ANY(${[...set]})`);
          created[t] = { n: Number(r.n), min: r.min, max: r.max };
        }

        // 3. Every foreign key in the database that points at a manifest table.
        const fks = (
          await q<{ name: string; child: string; parent: string; child_cols: string[]; parent_cols: string[]; del: string }>(Prisma.sql`SELECT c.conname::text AS name, ch.relname::text AS child, pa.relname::text AS parent, c.confdeltype::text AS del,
                    ARRAY(SELECT a.attname FROM unnest(c.conkey) WITH ORDINALITY k(n, o) JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.n ORDER BY k.o)::text[] AS child_cols,
                    ARRAY(SELECT a.attname FROM unnest(c.confkey) WITH ORDINALITY k(n, o) JOIN pg_attribute a ON a.attrelid = c.confrelid AND a.attnum = k.n ORDER BY k.o)::text[] AS parent_cols
               FROM pg_constraint c JOIN pg_class ch ON ch.oid = c.conrelid JOIN pg_class pa ON pa.oid = c.confrelid
              WHERE c.contype = 'f' AND pa.relname = ANY(${Object.keys(manifest)})`)
        ).map((f): Fk => ({ name: f.name, child: f.child, parent: f.parent, childCols: f.child_cols, parentCols: f.parent_cols, onDelete: ACTION[f.del] ?? f.del }));
        const hasId = new Set((await q<{ t: string }>(Prisma.sql`SELECT table_name::text AS t FROM information_schema.columns WHERE table_schema = current_schema() AND column_name = 'id'`)).map((r) => r.t));
        const references = [];
        for (const f of fks) {
          const parentIds = [...(manifest[f.parent] ?? [])];
          if (!parentIds.length) continue;
          const cc = Prisma.join(f.childCols.map((c) => Prisma.sql`ch.${ident(c)}`));
          const pc = Prisma.join(f.parentCols.map((c) => Prisma.sql`p.${ident(c)}`));
          const where = Prisma.sql`(${cc}) IN (SELECT ${pc} FROM ${ident(f.parent)} p WHERE p.id = ANY(${parentIds}))`;
          const [{ n }] = await q<{ n: bigint }>(Prisma.sql`SELECT count(*) AS n FROM ${ident(f.child)} ch WHERE ${where}`);
          if (!Number(n)) continue;
          let outside: number | null = null;
          if (hasId.has(f.child)) {
            const [{ o }] = await q<{ o: bigint }>(Prisma.sql`SELECT count(*) AS o FROM ${ident(f.child)} ch WHERE ${where} AND NOT (ch.id = ANY(${[...(manifest[f.child] ?? [])]}))`);
            outside = Number(o);
          }
          references.push({ fk: f.name, child: f.child, parent: f.parent, cols: f.childCols, onDelete: f.onDelete, rows: Number(n), outsideManifest: outside });
        }

        // 3b. Per-record evidence: identifying value, creation time and the link that ties each row to the run.
        type Rec = { id: string; created_at: Date | null; label: string; link: string };
        const M = (t: string) => [...(manifest[t] ?? [])];
        const U = M("user");
        const records: Record<string, Rec[]> = {
          academic_session: await q<Rec>(Prisma.sql`SELECT id, created_at, name AS label, 'name = <run>-<year>' AS link FROM academic_session WHERE id = ANY(${M("academic_session")}) ORDER BY created_at`),
          school_class: await q<Rec>(Prisma.sql`SELECT id, created_at, code || ' "' || name || '"' AS label, 'used by the run session''s section' AS link FROM school_class WHERE id = ANY(${M("school_class")})`),
          section: await q<Rec>(Prisma.sql`SELECT s.id, s.created_at, s.code AS label, 'academic_session ' || a.name AS link FROM section s JOIN academic_session a ON a.id = s.academic_session_id WHERE s.id = ANY(${M("section")})`),
          student: await q<Rec>(Prisma.sql`SELECT s.id, s.created_at, s.student_code || ' / ' || s.admission_no AS label, 'admitted to ' || a.name AS link FROM student s JOIN academic_session a ON a.id = s.admitted_session_id WHERE s.id = ANY(${M("student")}) ORDER BY s.created_at`),
          student_enrollment: await q<Rec>(Prisma.sql`SELECT e.id, e.created_at, st.student_code || ' ' || e.status::text AS label, 'session ' || a.name || ', section ' || se.code AS link FROM student_enrollment e JOIN student st ON st.id = e.student_id JOIN academic_session a ON a.id = e.academic_session_id JOIN section se ON se.id = e.section_id WHERE e.id = ANY(${M("student_enrollment")}) ORDER BY e.created_at`),
          certificate: await q<Rec>(Prisma.sql`SELECT c.id, c.created_at, c.type::text || ' ' || c.copy_kind::text || ' ' || c.status::text || coalesce(' ' || c.serial_no, '') AS label, 'student ' || st.student_code || coalesce(', duplicate of ' || c.duplicate_of_id, '') AS link FROM certificate c JOIN student st ON st.id = c.student_id WHERE c.id = ANY(${M("certificate")}) ORDER BY c.created_at`),
          generated_document: await q<Rec>(Prisma.sql`SELECT d.id, d.created_at, d.type::text || CASE WHEN d.revoked_at IS NULL THEN '' ELSE ' (revoked)' END AS label, coalesce('certificate ' || c.id || ' ' || coalesce(c.serial_no, ''), 'subject ' || d.subject_id) AS link FROM generated_document d LEFT JOIN certificate c ON c.document_id = d.id WHERE d.id = ANY(${M("generated_document")}) ORDER BY d.created_at`),
          stored_file: await q<Rec>(Prisma.sql`SELECT f.id, f.created_at, f.purpose || ' ' || f.mime_type || ' ' || f.size_bytes || ' B' AS label, 'file of document ' || d.id AS link FROM stored_file f LEFT JOIN generated_document d ON d.file_id = f.id WHERE f.id = ANY(${M("stored_file")}) ORDER BY f.created_at`),
          fee_category: await q<Rec>(Prisma.sql`SELECT id, created_at, code || ' "' || name || '"' AS label, 'code <tag>TUI' AS link FROM fee_category WHERE id = ANY(${M("fee_category")})`),
          fee_installment: await q<Rec>(Prisma.sql`SELECT i.id, i.created_at, i.name AS label, 'session ' || a.name AS link FROM fee_installment i JOIN academic_session a ON a.id = i.academic_session_id WHERE i.id = ANY(${M("fee_installment")})`),
          fee_structure: await q<Rec>(Prisma.sql`SELECT f.id, f.created_at, f.name AS label, 'session ' || a.name AS link FROM fee_structure f JOIN academic_session a ON a.id = f.academic_session_id WHERE f.id = ANY(${M("fee_structure")})`),
          fee_structure_item: await q<Rec>(Prisma.sql`SELECT i.id, NULL::timestamptz AS created_at, 'amount ' || i.amount::text AS label, 'structure ' || i.structure_id || ', category ' || c.code AS link FROM fee_structure_item i JOIN fee_category c ON c.id = i.category_id WHERE i.id = ANY(${M("fee_structure_item")})`),
          fee_invoice: await q<Rec>(Prisma.sql`SELECT v.id, v.created_at, coalesce(v.invoice_no, '(no number)') || ' ' || v.status::text || ' total ' || v.total::text || ' paid ' || v.paid_amount::text AS label, 'student ' || st.student_code AS link FROM fee_invoice v JOIN student st ON st.id = v.student_id WHERE v.id = ANY(${M("fee_invoice")}) ORDER BY st.student_code`),
          fee_invoice_item: await q<Rec>(Prisma.sql`SELECT i.id, NULL::timestamptz AS created_at, i.kind::text || ' ' || i.amount::text AS label, 'invoice ' || coalesce(v.invoice_no, v.id) AS link FROM fee_invoice_item i JOIN fee_invoice v ON v.id = i.invoice_id WHERE i.id = ANY(${M("fee_invoice_item")})`),
          user: await q<Rec>(Prisma.sql`SELECT id, created_at, username AS label, 'username <run>-*' AS link FROM "user" WHERE id = ANY(${U}) ORDER BY created_at`),
          role: await q<Rec>(Prisma.sql`SELECT id, created_at, key AS label, 'key <RUN>_ISSUER' AS link FROM role WHERE id = ANY(${M("role")})`),
          session: await q<Rec>(Prisma.sql`SELECT s.id, s.created_at, 'sign-in session' AS label, 'user ' || u.username AS link FROM session s JOIN "user" u ON u.id = s.user_id WHERE s.user_id = ANY(${U}) ORDER BY s.created_at`),
          user_role: await q<Rec>(Prisma.sql`SELECT ur.user_id || ':' || ur.role_id AS id, NULL::timestamptz AS created_at, r.key AS label, 'user ' || u.username AS link FROM user_role ur JOIN "user" u ON u.id = ur.user_id JOIN role r ON r.id = ur.role_id WHERE ur.user_id = ANY(${U})`),
          role_permission: await q<Rec>(Prisma.sql`SELECT rp.role_id || ':' || rp.permission_id AS id, NULL::timestamptz AS created_at, p.key || ' (' || rp.scope::text || ')' AS label, 'role ' || r.key AS link FROM role_permission rp JOIN role r ON r.id = rp.role_id JOIN permission p ON p.id = rp.permission_id WHERE rp.role_id = ANY(${M("role")})`),
        };

        // 4. Records that are kept, and other checks.
        const userIds = [...(manifest.user ?? [])];
        const allIds = Object.values(manifest).flatMap((s) => [...s]);
        const [audit] = await q<{ by_actor: bigint; by_entity: bigint }>(Prisma.sql`SELECT count(*) FILTER (WHERE actor_id = ANY(${userIds})) AS by_actor, count(*) FILTER (WHERE entity_id = ANY(${allIds})) AS by_entity FROM audit_log WHERE actor_id = ANY(${userIds}) OR entity_id = ANY(${allIds})`);
        const [settings] = await q<{ current: string | null }>(Prisma.sql`SELECT current_academic_session_id AS current FROM school_setting WHERE id = 'default'`);
        const payments = await q<{ id: string }>(Prisma.sql`SELECT id FROM fee_payment WHERE student_id = ANY(${[...(manifest.student ?? [])]})`);
        const sessionLikes = [...(manifest.academic_session ?? [])].map((i) => `%${i}%`);
        const counters = await q<{ key: string; value: number }>(Prisma.sql`SELECT key, value FROM sequence_counter WHERE key LIKE 'cert_%' OR key LIKE ANY(${sessionLikes})`);
        const otherBonafides = await q<{ n: bigint }>(Prisma.sql`SELECT count(*) AS n FROM certificate WHERE type = 'BONAFIDE' AND status IN ('ISSUING','ISSUED','CANCELLED') AND NOT (id = ANY(${[...(manifest.certificate ?? [])]}))`);
        const authSessions = await q<{ n: bigint }>(Prisma.sql`SELECT count(*) AS n FROM session WHERE user_id = ANY(${userIds})`);
        const userRoles = await q<{ n: bigint }>(Prisma.sql`SELECT count(*) AS n FROM user_role WHERE user_id = ANY(${userIds})`);
        const rolePerms = await q<{ n: bigint }>(Prisma.sql`SELECT count(*) AS n FROM role_permission WHERE role_id = ANY(${[...(manifest.role ?? [])]})`);
        const otherUsersInRole = await q<{ n: bigint }>(Prisma.sql`SELECT count(*) AS n FROM user_role WHERE role_id = ANY(${[...(manifest.role ?? [])]}) AND NOT (user_id = ANY(${userIds}))`);

        return {
          readOnly: ro,
          database: db,
          runs,
          counts: Object.fromEntries(Object.entries(manifest).map(([t, s]) => [t, s.size])),
          created,
          references,
          kept: {
            auditRows: { byActor: Number(audit.by_actor), byEntity: Number(audit.by_entity) },
            sequenceCounters: counters,
            payments: payments.length,
          },
          checks: {
            currentSessionIsLeftover: !!settings.current && !!manifest.academic_session?.has(settings.current),
            bonafidesOutsideManifest: Number(otherBonafides[0].n),
            authSessions: Number(authSessions[0].n),
            userRoles: Number(userRoles[0].n),
            rolePermissions: Number(rolePerms[0].n),
            otherUsersInLeftoverRole: Number(otherUsersInRole[0].n),
          },
          records,
          manifest: Object.fromEntries(Object.entries(manifest).map(([t, s]) => [t, [...s]])),
        };
      },
      { timeout: 300_000, maxWait: 20_000 },
    );
    const json = JSON.stringify(report, (_k, v) => (typeof v === "bigint" ? Number(v) : v), 2);
    if (process.env.KI120_OUT) writeFileSync(process.env.KI120_OUT, json);
    // Counts only on the console (security review L4); the full report goes to KI120_OUT.
    console.log(JSON.stringify({ readOnly: report.readOnly, runs: report.runs.length, counts: report.counts }));
    expect(report.readOnly).toBe("on");
    await prisma.$disconnect();
  }, 600_000);
});
