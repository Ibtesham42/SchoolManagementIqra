import { describe, expect, it } from "vitest";
import { backupsToRemove, KNOWN_TARGETS, openBackup, PRODUCTION, runBackupRestore, runProductionBackup, type BackupDeps } from "../../scripts/production/backup-core";
import type { DrillClient } from "../../scripts/backup-drill-core";
import { APP_TABLES_IN_FK_ORDER } from "../../scripts/db-tables";

const PASS = "synthetic passphrase";
const SECRET = "SYNTHETIC-PASSWORD-MARKER";
const url = (ep: string) => `postgresql://u:${SECRET}@${ep}.region.invalid/neondb?sslmode=verify-full`;

function fakeDb(over: { branch?: string; endpoint?: string; tables?: readonly string[]; readOnly?: string; count?: string } = {}) {
  const sql: string[] = [];
  const rows: Record<string, unknown[]> = { user: [{ id: "u1", employee_id: null }], stored_file: [{ id: "f1", deleted_at: null }] };
  const client: DrillClient = {
    async query<T>(q: string) {
      sql.push(q);
      let out: unknown[] = [];
      const t = /FROM "([a-z_]+)"/.exec(q)?.[1] ?? "";
      if (q.startsWith("SHOW")) out = [{ transaction_read_only: over.readOnly ?? "on" }];
      else if (q.includes("neon.branch_id")) out = [{ branch: over.branch ?? PRODUCTION.branch, endpoint: over.endpoint ?? PRODUCTION.endpoint }];
      else if (q.includes("information_schema")) out = (over.tables ?? APP_TABLES_IN_FK_ORDER).map((table_name) => ({ table_name }));
      else if (q.includes("_prisma_migrations")) out = [{ migration_name: "m1" }];
      else if (q.includes("md5(")) out = [{ n: over.count ?? String((rows[t] ?? []).length), md5: null }];
      else if (q.startsWith("SELECT *")) out = rows[t] ?? [];
      return { rows: out as T[] };
    },
    end: async () => void sql.push("END"),
  };
  return { client, sql };
}

function setup(db = fakeDb(), files: Record<string, Buffer> = {}) {
  const log: string[] = [];
  const deps: BackupDeps = {
    connect: async () => db.client,
    list: () => Object.keys(files),
    write: (n, d) => void (files[n] = d),
    read: (n) => files[n],
    rename: (a, b) => { files[b] = files[a]; delete files[a]; },
    remove: (n) => void delete files[n],
    now: () => new Date("2026-12-24T07:30:05Z"),
    log: (l) => void log.push(l),
  };
  return { deps, files, log, sql: db.sql };
}

describe("Production backup", () => {
  it("reads one read-only snapshot, saves it encrypted and says that uploaded files are not included", async () => {
    const s = setup();
    expect(await runProductionBackup(url(PRODUCTION.endpoint), PASS, s.deps)).toBe("school-20261224-073005.scbak");
    expect(Object.keys(s.files)).toEqual(["school-20261224-073005.scbak"]);
    expect(s.sql[0]).toBe("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    expect(s.sql.some((q) => /^\s*(INSERT|UPDATE|DELETE|ALTER|DROP|TRUNCATE|COMMIT)/i.test(q))).toBe(false);
    const p = openBackup(s.files["school-20261224-073005.scbak"], PASS);
    expect(Object.keys(p.tables)).toEqual([...APP_TABLES_IN_FK_ORDER]);
    expect(p.tables.user).toEqual([{ id: "u1", employee_id: null }]);
    expect(s.files["school-20261224-073005.scbak"].toString("latin1")).not.toContain("employee_id");
    expect(s.log.join()).toContain("1 uploaded files (photos, documents) are NOT in this backup");
  });

  it.each([
    ["another address", url("ep-other-aaaa1111"), {}, /not the Production address/],
    ["the pooled address", url(`${PRODUCTION.endpoint}-pooler`), {}, /not the Production address/],
    ["a redirected address", `${url(PRODUCTION.endpoint)}&host=elsewhere.invalid`, {}, /redirects/],
    ["another server", url(PRODUCTION.endpoint), { branch: "br-other-aaaa1111" }, /not the Production database/],
    ["a session that can write", url(PRODUCTION.endpoint), { readOnly: "off" }, /not read-only/],
    ["a table the script doesn't know", url(PRODUCTION.endpoint), { tables: [...APP_TABLES_IN_FK_ORDER, "new_table"] }, /new_table/],
    ["an incomplete read", url(PRODUCTION.endpoint), { count: "7" }, /not read completely/],
  ])("refuses %s, saves nothing and leaks nothing", async (_n, address, over, message) => {
    const old = { "school-20200101-000000.scbak": Buffer.from("x") };
    const s = setup(fakeDb(over), old);
    const e = await runProductionBackup(address, PASS, s.deps).catch((x: Error) => x);
    expect((e as Error).message).toMatch(message);
    expect((e as Error).message).not.toContain(SECRET);
    expect(Object.keys(s.files)).toEqual(["school-20200101-000000.scbak"]);
  });

  it("a file that can't be read back is removed and old backups stay", async () => {
    const s = setup(fakeDb(), { "school-20200101-000000.scbak": Buffer.from("x") });
    s.deps.read = (n) => Buffer.concat([s.files[n].subarray(0, -1), Buffer.from([s.files[n].at(-1)! ^ 1])]);
    await expect(runProductionBackup(url(PRODUCTION.endpoint), PASS, s.deps)).rejects.toThrow(/decrypted/);
    expect(Object.keys(s.files)).toEqual(["school-20200101-000000.scbak"]);
  });
});

describe("which old backups are removed", () => {
  it("keeps 30 days and the first of 12 months, and never touches other files", () => {
    const names = Array.from({ length: 500 }, (_, i) => `school-${new Date(Date.UTC(2025, 0, 1 + i)).toISOString().slice(0, 10).replace(/-/g, "")}-073000.scbak`);
    const gone = new Set(backupsToRemove([...names, "photo.jpg", "backup-log.txt"]));
    const kept = names.filter((n) => !gone.has(n));
    expect(kept.slice(-30)).toEqual(names.slice(-30));
    expect(kept.filter((n) => /01-073000/.test(n)).length).toBe(12);
    expect(kept.length).toBeLessThanOrEqual(42);
    expect([...gone].every((n) => names.includes(n))).toBe(true);
    expect(backupsToRemove(names.slice(0, 5))).toEqual([]);
  });
});

describe("restore", () => {
  const dev = { DATABASE_URL: url("ep-dev-bbbb2222-pooler"), DIRECT_URL: url("ep-dev-bbbb2222"), SEED_TARGET_BRANCH_ID: "br-dev-bbbb2222", SEED_TARGET_ENDPOINT_ID: "ep-dev-bbbb2222", FORBIDDEN_BRANCH_IDS: "br-x-aaaa1111", FORBIDDEN_ENDPOINT_IDS: "ep-x-aaaa1111" };
  const target = (branch: string, ep: string) => ({ DIRECT_URL: url(ep), DRILL_TARGET_BRANCH_ID: branch, DRILL_TARGET_ENDPOINT_ID: ep });
  const file = async () => {
    const s = setup();
    return s.files[await runProductionBackup(url(PRODUCTION.endpoint), PASS, s.deps)];
  };
  it("never writes to Production, even if the .env list forgets it", async () => {
    let connected = false;
    await expect(runBackupRestore(await file(), PASS, dev, target(PRODUCTION.branch, PRODUCTION.endpoint), async () => ((connected = true), fakeDb().client), () => {})).rejects.toThrow(/FORBIDDEN/);
    expect(connected).toBe(false);
  });
  it.each([
    ["Production", PRODUCTION.branch, PRODUCTION.endpoint],
    ["Development", "br-morning-scene-aoxm8ctk", "ep-quiet-river-aoywr8xg"],
    ["Test", "br-purple-credit-aooeex9m", "ep-quiet-brook-aoktw1hh"],
  ])("without .env, still refuses %s before connecting", async (_n, branch, ep) => {
    let connected = false;
    await expect(runBackupRestore(await file(), PASS, KNOWN_TARGETS, target(branch, ep), async () => ((connected = true), fakeDb().client), () => {})).rejects.toThrow(/Refusing/);
    expect(connected).toBe(false);
  });
  it("refuses a database that already has rows", async () => {
    const db = fakeDb({ branch: "br-drill-dddd4444", endpoint: "ep-drill-dddd4444" });
    await expect(runBackupRestore(await file(), PASS, dev, target("br-drill-dddd4444", "ep-drill-dddd4444"), async () => db.client, () => {})).rejects.toThrow(/not empty/);
    expect(db.sql.some((q) => q.startsWith("INSERT"))).toBe(false);
  });
});
