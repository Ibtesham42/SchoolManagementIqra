import { randomBytes } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DEMO_LOGINS, type DemoLogin } from "../../scripts/demo/target";

/**
 * Rehearsal of the demo loader: every real migration, then the whole load through the ERP's own services, against a
 * throwaway in-memory Postgres on this machine. No network and no Neon database.
 */
const MIGRATIONS = join(__dirname, "..", "..", "prisma", "migrations");
const passwords = Object.fromEntries(Object.keys(DEMO_LOGINS).map((k) => [k, randomBytes(18).toString("base64url")])) as Record<DemoLogin, string>;

describe("demo loader (in-memory rehearsal)", () => {
  let pg: PGlite;
  let server: PGLiteSocketServer;
  let load: typeof import("../../scripts/demo/load");
  let prisma: (typeof import("@/lib/db"))["prisma"];
  let identityChecks = 0;
  const lines: string[] = [];
  const run = () => load.loadDemo({ passwords, verifyIdentity: async () => void identityChecks++, log: (l) => lines.push(l) });

  beforeAll(async () => {
    const { vector } = await import("@electric-sql/pglite/vector");
    pg = new PGlite({ extensions: { vector } });
    for (const d of readdirSync(MIGRATIONS).sort()) {
      const file = join(MIGRATIONS, d, "migration.sql");
      if (existsSync(file)) await pg.exec(readFileSync(file, "utf8"));
    }
    server = new PGLiteSocketServer({ db: pg, port: 0, host: "127.0.0.1", maxConnections: 10 });
    await server.start();
    process.env.DATABASE_URL = `postgresql://postgres:postgres@${server.getServerConn()}/postgres?sslmode=disable`;
    process.env.APP_URL = "http://localhost:3000";
    load = await import("../../scripts/demo/load");
    ({ prisma } = await import("@/lib/db"));
  }, 120_000);

  afterAll(async () => {
    await prisma?.$disconnect();
    await server?.stop();
    await pg?.close();
    delete process.env.DATABASE_URL;
  }, 30_000);

  it("fills an empty database, with working logins and nobody left signed in", async () => {
    const totals = await run();
    expect(totals).toMatchObject({ staff: 8, students: 50, sections: 5 });
    expect(identityChecks).toBe(1);
    expect(await prisma.student.count()).toBe(50);
    expect(await prisma.studentAttendance.count()).toBe(totals.attendanceDays * 50);
    expect(await prisma.reportCard.count()).toBe(50);
    expect(await prisma.feePayment.count()).toBe(totals.payments);
    expect(await prisma.session.count()).toBe(0);

    const { verifyPassword } = await import("@/lib/auth/password");
    for (const [login, username] of Object.entries(DEMO_LOGINS) as [DemoLogin, string][]) {
      const u = await prisma.user.findUniqueOrThrow({ where: { username }, select: { passwordHash: true, mustChangePassword: true, isActive: true } });
      expect([username, await verifyPassword(u.passwordHash, passwords[login]), u.mustChangePassword, u.isActive]).toEqual([username, true, false, true]);
    }
    expect(lines.join("\n")).not.toMatch(new RegExp(Object.values(passwords).join("|")));
  }, 240_000);

  it("refuses a database that already has data, and writes nothing", async () => {
    const before = await prisma.auditLog.count();
    await expect(run()).rejects.toThrow(/already has users, employees, students/);
    expect(await prisma.auditLog.count()).toBe(before);
  }, 30_000);
});
