import { writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { Prisma } from "@/generated/prisma/client";
import { integrationEnabled } from "../test-scope";

/**
 * KI-118 Stage 1a — READ-ONLY inventory of academic sessions on the Test branch (2026-12-22). Stage 0 found 45 sessions
 * and no free past fixture year, so the full regression cannot start until leftover synthetic sessions are removed.
 * This file only LISTS them, so the owner can choose; nothing is deleted here (a deletion needs a separate exact-id
 * manifest and owner approval, as for KI-120).
 *
 * Never part of a normal integration run: it needs KI118_INVENTORY=1 as well as the integration gate, and the S-05
 * global setup proves the target is the Test branch. ONE transaction opened with SET TRANSACTION READ ONLY.
 *
 * Per session: id, name, dates, status, created_at, whether it is the school's current session, the account that
 * created it (from its `session.create` audit row: test accounts carry their run id in the username; a session
 * written straight to the table by a fixture has no audit row), and the number of rows that reference it directly,
 * per table (every foreign key to academic_session, read from pg_catalog). Output: KI118_OUT (JSON).
 */
const enabled = integrationEnabled();
const wanted = process.env.KI118_INVENTORY === "1";

describe.skipIf(!enabled)("KI-118 read-only session inventory", () => {
  it.skipIf(!wanted)("lists every academic session without writing", async () => {
    const out = process.env.KI118_OUT;
    expect(out, "KI118_OUT must name the output file").toBeTruthy();
    const { prisma } = await import("@/lib/db");
    const report = await prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`SET TRANSACTION READ ONLY`;
        const [{ ro }] = await tx.$queryRaw<{ ro: string }[]>`SELECT current_setting('transaction_read_only') AS ro`;
        const ident = (x: string) => {
          if (!/^[a-z_][a-z0-9_]*$/.test(x)) throw new Error(`unexpected identifier ${x}`);
          return Prisma.raw(`"${x}"`);
        };
        const sessions = await tx.$queryRaw<{ id: string; name: string; start: string; end: string; status: string; created_at: Date }[]>`
          SELECT id, name, start_date::text AS start, end_date::text AS end, status::text AS status, created_at
          FROM academic_session ORDER BY start_date, name`;
        const [cur] = await tx.$queryRaw<{ id: string | null }[]>`SELECT current_academic_session_id AS id FROM school_setting LIMIT 1`;
        const creators = await tx.$queryRaw<{ entity_id: string; actor: string | null; label: string | null; at: Date }[]>`
          SELECT a.entity_id, u.username AS actor, a.actor_label AS label, a.at
          FROM audit_log a LEFT JOIN "user" u ON u.id = a.actor_id
          WHERE a.action = 'session.create'`;
        const fks = await tx.$queryRaw<{ child: string; column: string }[]>`
          SELECT cc.relname AS child, ca.attname AS column
          FROM pg_constraint k
          JOIN pg_class cc ON cc.oid = k.conrelid
          JOIN pg_class pc ON pc.oid = k.confrelid
          JOIN pg_attribute ca ON ca.attrelid = k.conrelid AND ca.attnum = k.conkey[1]
          JOIN pg_attribute pa ON pa.attrelid = k.confrelid AND pa.attnum = k.confkey[1]
          WHERE k.contype = 'f' AND pc.relname = 'academic_session' AND pa.attname = 'id'
            AND cc.relnamespace = current_schema()::regnamespace
          ORDER BY 1, 2`;
        const refs: Record<string, Record<string, number>> = {};
        for (const fk of fks) {
          const rows = await tx.$queryRaw<{ id: string; n: bigint }[]>(
            Prisma.sql`SELECT ${ident(fk.column)} AS id, count(*) AS n FROM ${ident(fk.child)} WHERE ${ident(fk.column)} IS NOT NULL GROUP BY 1`,
          );
          for (const r of rows) (refs[r.id] ??= {})[`${fk.child}.${fk.column}`] = Number(r.n);
        }
        return {
          at: new Date().toISOString(),
          readOnly: ro,
          foreignKeys: fks.map((f) => `${f.child}.${f.column}`),
          sessions: sessions.map((s) => {
            const c = creators.find((x) => x.entity_id === s.id);
            return {
              id: s.id,
              name: s.name,
              start: s.start,
              end: s.end,
              status: s.status,
              createdAt: s.created_at.toISOString(),
              current: s.id === cur?.id,
              createdBy: c ? (c.actor ?? c.label ?? "(deleted account)") : null,
              references: refs[s.id] ?? {},
            };
          }),
        };
      },
      { timeout: 120_000, maxWait: 20_000 },
    );
    expect(report.readOnly).toBe("on");
    writeFileSync(out!, JSON.stringify(report, null, 1));
    console.log(`[ki118-inventory] ${report.sessions.length} sessions; ${report.foreignKeys.length} foreign keys to academic_session; current ${report.sessions.find((s) => s.current)?.name ?? "none"}`);
  }, 180_000);
});
