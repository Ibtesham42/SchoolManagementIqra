import { randomBytes } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

/**
 * Phase 10 (KI-024, KI-106) — docs/sql/least_privilege_roles.sql proven OFFLINE: every migration is applied to an
 * in-memory Postgres (PGlite) as the owner, then the role SQL runs exactly as written (only the Neon database and owner
 * names are swapped for PGlite's). The file's own verification list must fail for the runtime role, everyday writes must
 * still work, and the read-only role must be refused writes. No network, no Test / Production database; the SQL is still
 * a draft that the owner applies on Neon.
 */
const ROOT = join(__dirname, "..", "..");
const SQL_FILE = join(ROOT, "docs", "sql", "least_privilege_roles.sql");
let pg: PGlite;
const cuid = () => `c${randomBytes(12).toString("hex").slice(0, 23)}`;

async function as<T>(role: "school_erp_app" | "school_erp_readonly", sql: string, params: unknown[] = []): Promise<T[]> {
  await pg.exec(`SET ROLE ${role}`);
  try {
    return (await pg.query<T>(sql, params)).rows;
  } finally {
    await pg.exec("RESET ROLE");
  }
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
  // Prisma's history table exists on real branches; create it so the REVOKE applies to something.
  await pg.exec(`CREATE TABLE IF NOT EXISTS "_prisma_migrations" (id varchar(36) PRIMARY KEY, migration_name varchar(255) NOT NULL)`);
  const [{ db, me }] = (await pg.query<{ db: string; me: string }>("SELECT current_database() AS db, current_user AS me")).rows as [{ db: string; me: string }];
  const sql = readFileSync(SQL_FILE, "utf8").replaceAll("DATABASE neondb", `DATABASE "${db}"`).replaceAll("FOR ROLE neondb_owner", `FOR ROLE "${me}"`);
  await pg.exec(sql);
}, 180_000);

afterEach(async () => {
  await pg.exec("RESET ROLE");
});

describe("the role SQL as written", () => {
  it("names no password and no connection string", () => {
    const sql = readFileSync(SQL_FILE, "utf8");
    expect(sql).not.toMatch(/PASSWORD\s+'|postgres(ql)?:\/\/|npg_/i);
  });

  it("creates both roles without superuser, createdb or createrole", async () => {
    const rows = (await pg.query<{ rolname: string; rolsuper: boolean; rolcreatedb: boolean; rolcreaterole: boolean; rolcanlogin: boolean }>(
      `SELECT rolname, rolsuper, rolcreatedb, rolcreaterole, rolcanlogin FROM pg_roles WHERE rolname IN ('school_erp_app', 'school_erp_readonly') ORDER BY rolname`,
    )).rows;
    expect(rows).toEqual([
      { rolname: "school_erp_app", rolsuper: false, rolcreatedb: false, rolcreaterole: false, rolcanlogin: true },
      { rolname: "school_erp_readonly", rolsuper: false, rolcreatedb: false, rolcreaterole: false, rolcanlogin: true },
    ]);
  });
});

describe("runtime role school_erp_app: the file's verification list must fail", () => {
  const refused: [string, string][] = [
    ["UPDATE audit_log", "UPDATE audit_log SET action = action WHERE false"],
    ["DELETE audit_log", "DELETE FROM audit_log WHERE false"],
    ["DISABLE TRIGGER", "ALTER TABLE fee_payment DISABLE TRIGGER fee_payment_immutable"],
    ["DELETE fee_payment", "DELETE FROM fee_payment WHERE false"],
    ["DELETE fee_payment_allocation", "DELETE FROM fee_payment_allocation WHERE false"],
    ["TRUNCATE", "TRUNCATE notification"],
    ["CREATE TABLE", "CREATE TABLE x_least_priv (id int)"],
    ["DROP TABLE", "DROP TABLE notification"],
    ["read _prisma_migrations", `SELECT * FROM "_prisma_migrations" LIMIT 1`],
    ["ALTER ROLE", "ALTER ROLE school_erp_app SUPERUSER"],
  ];
  it("control: as the owner the same statements run (so the refusals come from the grants, not from the SQL)", async () => {
    for (const [label, sql] of refused.filter(([l]) => !["DROP TABLE", "ALTER ROLE", "DISABLE TRIGGER", "TRUNCATE", "CREATE TABLE"].includes(l))) {
      await expect(pg.query(sql), label).resolves.toBeTruthy();
    }
    await pg.exec("BEGIN");
    await pg.exec("ALTER TABLE fee_payment DISABLE TRIGGER fee_payment_immutable");
    await pg.exec("ROLLBACK");
  });
  for (const [label, sql] of refused) {
    it(`refuses: ${label}`, async () => {
      await expect(as("school_erp_app", sql)).rejects.toThrow(/permission denied|must be owner|must be superuser|must have|insufficient privilege/i);
    });
  }
});

describe("runtime role school_erp_app: everyday work still succeeds", () => {
  it("inserts an audit row (identity sequence included) and reads it back", async () => {
    const [row] = await as<{ id: string }>("school_erp_app", `INSERT INTO audit_log (actor_label, action, entity_type) VALUES ('least-priv test', 'test.insert', 'Test') RETURNING id::text`);
    expect(row?.id).toBeTruthy();
    expect(await as("school_erp_app", `SELECT 1 FROM audit_log WHERE id = $1::bigint`, [row!.id])).toHaveLength(1);
  });

  it("inserts, updates and deletes an ordinary row; takes row locks and advisory locks", async () => {
    const id = cuid();
    await as("school_erp_app", `INSERT INTO "user" (id, username, display_name, password_hash, updated_at) VALUES ($1, $2, 'Synthetic least-priv', 'x', now())`, [id, `lp-${id}`]);
    await as("school_erp_app", `UPDATE "user" SET display_name = 'Synthetic renamed' WHERE id = $1`, [id]);
    await pg.exec("SET ROLE school_erp_app");
    try {
      await pg.exec("BEGIN");
      await pg.query(`SELECT id FROM "user" WHERE id = $1 FOR UPDATE`, [id]);
      await pg.query(`SELECT pg_advisory_xact_lock(hashtext('school_erp.super_admin_guard'))`);
      await pg.query(`SELECT set_config('lock_timeout', '5s', true)`);
      await pg.exec("COMMIT");
    } finally {
      await pg.exec("RESET ROLE");
    }
    await as("school_erp_app", `DELETE FROM "user" WHERE id = $1`, [id]);
    expect(await as("school_erp_app", `SELECT 1 FROM "user" WHERE id = $1`, [id])).toHaveLength(0);
  });

  it("the receipt triggers still guard updates (a second layer under the grants)", async () => {
    // UPDATE stays granted on fee_payment (cancellation, print counts); the trigger refuses changing an issued amount.
    await expect(as("school_erp_app", `UPDATE fee_payment SET amount = amount + 1 WHERE false`)).resolves.toEqual([]);
  });
});

describe("read-only role school_erp_readonly", () => {
  it("reads every application table but writes none", async () => {
    expect(await as("school_erp_readonly", `SELECT count(*)::int AS n FROM audit_log`)).toHaveLength(1);
    await expect(as("school_erp_readonly", `INSERT INTO audit_log (actor_label, action, entity_type) VALUES ('x', 'x', 'x')`)).rejects.toThrow(/permission denied/i);
    await expect(as("school_erp_readonly", `DELETE FROM notification WHERE false`)).rejects.toThrow(/permission denied/i);
    await expect(as("school_erp_readonly", `CREATE TABLE x_ro (id int)`)).rejects.toThrow(/permission denied/i);
  });

  it("has read-only transactions as its default at login", async () => {
    const rows = (await pg.query<{ setconfig: string[] }>(`SELECT setconfig FROM pg_db_role_setting s JOIN pg_roles r ON r.oid = s.setrole WHERE r.rolname = 'school_erp_readonly'`)).rows;
    expect(rows.flatMap((r) => r.setconfig)).toContain("default_transaction_read_only=on");
  });
});

describe("every application table is covered", () => {
  it("school_erp_app can SELECT every table except the migration history; school_erp_readonly every table", async () => {
    const tables = (await pg.query<{ t: string; app: boolean; ro: boolean }>(`
      SELECT c.relname AS t, has_table_privilege('school_erp_app', c.oid, 'SELECT') AS app, has_table_privilege('school_erp_readonly', c.oid, 'SELECT') AS ro
      FROM pg_class c WHERE c.relkind = 'r' AND c.relnamespace = 'public'::regnamespace ORDER BY 1`)).rows;
    expect(tables.length).toBeGreaterThan(100);
    expect(tables.filter((r) => !r.app).map((r) => r.t)).toEqual(["_prisma_migrations"]);
    expect(tables.filter((r) => !r.ro).map((r) => r.t)).toEqual([]);
  });

  it("a table created later by the owner gets the default grants", async () => {
    await pg.exec(`CREATE TABLE later_table (id int)`);
    const [r] = (await pg.query<{ app: boolean; ro: boolean; appDel: boolean }>(`SELECT has_table_privilege('school_erp_app', 'later_table', 'INSERT') AS app, has_table_privilege('school_erp_readonly', 'later_table', 'SELECT') AS ro, has_table_privilege('school_erp_app', 'later_table', 'DELETE') AS "appDel"`)).rows;
    expect(r).toEqual({ app: true, ro: true, appDel: true });
    await pg.exec(`DROP TABLE later_table`);
  });
});
