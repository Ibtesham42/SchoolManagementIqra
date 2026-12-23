import { describe, expect, it } from "vitest";
import { compareSnapshots, type Snapshot } from "../integration/stage2-table-check";

/** KI-132: after every Stage 2 file, any row the cleanup did not account for must stop the run. */
const snap = (tables: Record<string, number>, over: Partial<Snapshot> = {}): Snapshot => ({
  readOnly: "on",
  tables: Object.fromEntries(Object.entries(tables).map(([t, n]) => [t, { count: n, hash: `h${n}` }])),
  auditLog: { maxId: "10", hashUpToMax: "a", hashUpToBase: "a" },
  ki125: { users: { count: 24, hash: "k" } },
  currentSession: "2026-27",
  ...over,
});
const base = { guardian: 15, student: 0, audit_log: 100, sequence_counter: 98, rate_limit_bucket: 66, usage_counter: 1 };
const check = (t: Partial<typeof base>, over: Partial<Snapshot> = {}) => compareSnapshots(snap(base), snap({ ...base, ...t }, over));

describe("Stage 2 table check", () => {
  it("identical snapshots are clean", () => expect(check({})).toEqual({ stops: [], notes: [] }));

  it("the real KI-132 case: three extra guardians stop the run", () => {
    expect(check({ guardian: 18 }).stops).toEqual(["guardian: 15 → 18 rows (unexplained)"]);
  });

  it("missing rows stop the run too", () => expect(check({ guardian: 14 }).stops).toHaveLength(1));

  it("the audit log and shared counters may grow (noted), never shrink", () => {
    const grown = check({ audit_log: 150, sequence_counter: 99, usage_counter: 2 });
    expect(grown.stops).toEqual([]);
    expect(grown.notes).toHaveLength(3);
    for (const t of ["audit_log", "sequence_counter", "usage_counter"] as const) expect(check({ [t]: 0 }).stops, t).toHaveLength(1);
  });

  it("expiring rate-limit counters may move either way", () => {
    expect(check({ rate_limit_bucket: 70 }).stops).toEqual([]);
    expect(check({ rate_limit_bucket: 2 }).stops).toEqual([]);
  });

  it("changed content with the same count stops the run; a row only touched (updated_at) is noted", () => {
    const pair = (b: object, a: object) => {
      const before = snap(base);
      const after = snap(base);
      before.tables.guardian = { count: 15, hash: "x", ...b };
      after.tables.guardian = { count: 15, hash: "y", ...a };
      return compareSnapshots(before, after);
    };
    expect(pair({ content: "c" }, { content: "d" }).stops).toEqual(["guardian: same count, changed content (unexplained)"]);
    expect(pair({}, {}).stops).toHaveLength(1); // no content hash = not proven identical
    expect(pair({}, { content: "c" }).stops).toHaveLength(1);
    expect(pair({ content: "c" }, { content: "c" })).toEqual({ stops: [], notes: ["guardian: rows touched (updated_at only), content identical"] });
  });

  it("shared counters may change value without a new row", () => {
    const after = snap(base);
    after.tables.sequence_counter = { count: 98, hash: "moved" };
    expect(compareSnapshots(snap(base), after).stops).toEqual([]);
    after.tables.audit_log = { count: 100, hash: "edited" };
    expect(compareSnapshots(snap(base), after).stops).toHaveLength(1); // audit rows never change in place
  });

  it("a table that appears or disappears stops the run", () => {
    expect(compareSnapshots(snap(base), snap({ ...base, extra: 0 })).stops).toHaveLength(1);
    expect(compareSnapshots(snap({ ...base, extra: 0 }), snap(base)).stops).toHaveLength(1);
  });

  it("KI-125, earlier audit rows, the current session and read-only mode are all enforced", () => {
    expect(check({}, { ki125: { users: { count: 24, hash: "x" } } }).stops).toEqual(["KI-125 rows differ"]);
    expect(check({}, { auditLog: { maxId: "20", hashUpToMax: "b", hashUpToBase: "x" } }).stops).toHaveLength(1);
    expect(check({}, { auditLog: { maxId: "20", hashUpToMax: "b" } }).stops).toHaveLength(1); // not compared = not proven
    expect(check({}, { currentSession: null }).stops).toHaveLength(1);
    expect(check({}, { readOnly: "off" }).stops).toHaveLength(1);
    expect(compareSnapshots(snap({}, { ki125: {} }), snap({}, { ki125: {} })).stops).toHaveLength(2); // empty snapshots prove nothing
  });
});
