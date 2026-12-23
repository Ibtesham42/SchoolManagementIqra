import { writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { Prisma } from "@/generated/prisma/client";
import { integrationEnabled } from "../test-scope";

/**
 * READ-ONLY snapshot of the Test branch, taken before and after an owner-approved e2e run (Phase 8, owner rule after
 * KI-125). Never part of a normal integration run: it needs E2E_BASELINE=1 as well as the integration gate, and the S-05
 * global setup proves the target is the Test branch before anything connects.
 *
 * ONE transaction opened with SET TRANSACTION READ ONLY, so Postgres itself refuses any write. Records, per public
 * table: row count and an order-independent content hash; audit_log: count, highest id and the hash of every row up to
 * it (so "earlier rows unchanged" can be proven after the run); the KI-125 rows (owner-retained `cmsp…` users, their
 * sessions and roles, `cmsp…` pages and their sections); the current academic session. Writes JSON to E2E_BASELINE_OUT.
 */
const enabled = integrationEnabled();
const wanted = process.env.E2E_BASELINE === "1";

describe.skipIf(!enabled)("e2e read-only baseline", () => {
  it.skipIf(!wanted)("snapshots Test without writing", async () => {
    const out = process.env.E2E_BASELINE_OUT;
    expect(out, "E2E_BASELINE_OUT must name the output file").toBeTruthy();
    const { prisma } = await import("@/lib/db");
    const snap = await prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`SET TRANSACTION READ ONLY`;
        const [{ ro }] = await tx.$queryRaw<{ ro: string }[]>`SELECT current_setting('transaction_read_only') AS ro`;
        const ident = (x: string) => {
          if (!/^[a-z_][a-z0-9_]*$/.test(x)) throw new Error(`unexpected identifier ${x}`);
          return Prisma.raw(`"${x}"`);
        };
        const tables = (await tx.$queryRaw<{ t: string }[]>`SELECT tablename AS t FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename`).map((r) => r.t);
        // `content` ignores updated_at: a row a suite changed and put back is touched, not changed (KI-132 table check).
        const perTable: Record<string, { count: number; hash: string; content: string }> = {};
        for (const t of tables) {
          const [r] = await tx.$queryRaw<{ n: bigint; h: string | null; c: string | null }[]>(
            Prisma.sql`SELECT count(*) AS n, md5(coalesce(string_agg(md5(x::text), '' ORDER BY md5(x::text)), '')) AS h,
              md5(coalesce(string_agg(md5((to_jsonb(x) - 'updated_at')::text), '' ORDER BY md5((to_jsonb(x) - 'updated_at')::text)), '')) AS c FROM ${ident(t)} x`,
          );
          perTable[t] = { count: Number(r!.n), hash: r!.h ?? "", content: r!.c ?? "" };
        }
        const [audit] = await tx.$queryRaw<{ n: bigint; max: bigint | null }[]>`SELECT count(*) AS n, max(id) AS max FROM audit_log`;
        const maxId = audit!.max ?? BigInt(0);
        const [auditHash] = await tx.$queryRaw<{ h: string | null }[]>`SELECT md5(coalesce(string_agg(md5(a::text), '' ORDER BY a.id), '')) AS h FROM audit_log a WHERE a.id <= ${maxId}`;
        // After a run: the hash of the rows up to the BEFORE snapshot's highest id proves earlier rows are unchanged.
        const upTo = process.env.E2E_BASELINE_AUDIT_UPTO;
        const hashUpToBase = upTo && /^[0-9]{1,18}$/.test(upTo)
          ? ((await tx.$queryRaw<{ h: string | null }[]>`SELECT md5(coalesce(string_agg(md5(a::text), '' ORDER BY a.id), '')) AS h FROM audit_log a WHERE a.id <= ${BigInt(upTo)}`)[0]!.h ?? "")
          : undefined;
        const hashOf = async (sql: Prisma.Sql) => {
          const [r] = await tx.$queryRaw<{ n: bigint; h: string | null }[]>(Prisma.sql`SELECT count(*) AS n, md5(coalesce(string_agg(md5(x::text), '' ORDER BY md5(x::text)), '')) AS h FROM (${sql}) x`);
          return { count: Number(r!.n), hash: r!.h ?? "" };
        };
        const ki125 = {
          users: await hashOf(Prisma.sql`SELECT * FROM "user" WHERE username LIKE 'cmsp%'`),
          sessions: await hashOf(Prisma.sql`SELECT s.* FROM session s JOIN "user" u ON u.id = s.user_id WHERE u.username LIKE 'cmsp%'`),
          userRoles: await hashOf(Prisma.sql`SELECT ur.* FROM user_role ur JOIN "user" u ON u.id = ur.user_id WHERE u.username LIKE 'cmsp%'`),
          pages: await hashOf(Prisma.sql`SELECT * FROM cms_page WHERE slug LIKE 'cmsp%'`),
          sections: await hashOf(Prisma.sql`SELECT s.* FROM cms_section s JOIN cms_page p ON p.id = s.page_id WHERE p.slug LIKE 'cmsp%'`),
        };
        const [cur] = await tx.$queryRaw<{ name: string | null }[]>`SELECT a.name FROM school_setting s LEFT JOIN academic_session a ON a.id = s.current_academic_session_id LIMIT 1`;
        // KI-118 cause 2: free past years for fixture sessions (same rule as fixture-year.ts: 1991 … now − span − 1, no overlap).
        const ranges = await tx.$queryRaw<{ s: Date; e: Date }[]>`SELECT start_date AS s, end_date AS e FROM academic_session`;
        const freeYears = (span: number) => {
          const out: number[] = [];
          for (let y = 1991; y <= new Date().getUTCFullYear() - span - 1; y++) {
            const from = Date.UTC(y, 3, 1);
            const to = Date.UTC(y + span, 2, 31);
            if (!ranges.some((r) => r.s.getTime() <= to && r.e.getTime() >= from)) out.push(y);
          }
          return out;
        };
        const fixtureYears = { span1: freeYears(1), span2: freeYears(2), sessionsTotal: ranges.length };
        return {
          at: new Date().toISOString(),
          readOnly: ro,
          tables: perTable,
          auditLog: { count: Number(audit!.n), maxId: maxId.toString(), hashUpToMax: auditHash!.h ?? "", ...(hashUpToBase !== undefined ? { hashUpToBase } : {}) },
          ki125,
          currentSession: cur?.name ?? null,
          fixtureYears,
        };
      },
      { timeout: 120_000, maxWait: 20_000 },
    );
    expect(snap.readOnly).toBe("on");
    writeFileSync(out!, JSON.stringify(snap, null, 1));
    console.log(`[baseline] ${Object.keys(snap.tables).length} tables; audit_log ${snap.auditLog.count}; current session ${snap.currentSession}; KI-125 users ${snap.ki125.users.count}, pages ${snap.ki125.pages.count}; free fixture years span1 ${snap.fixtureYears.span1.length}, span2 ${snap.fixtureYears.span2.length} (sessions ${snap.fixtureYears.sessionsTotal})`);
  }, 180_000);
});
