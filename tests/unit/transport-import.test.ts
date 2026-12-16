import { describe, expect, it } from "vitest";
import { buildPermissionMap, type AuthContext } from "@/lib/rbac/authorize";
import { normalizeGrant, ROLES } from "@/lib/rbac/catalog";
import { canImportTransport, confirmTransportImport, previewTransportImport, transportImportTemplate } from "@/modules/transport/transport-import.service";
import { planTransportImport, TRANSPORT_IMPORT_EXAMPLE, TRANSPORT_IMPORT_HEADER, transportImportLookups, type TransportImportContext } from "@/modules/transport/transport-import.rules";

/** Phase 7F-M3 — transport allocation import (pure planning) and who may run it. */
const H = [...TRANSPORT_IMPORT_HEADER];
const t = (...rows: string[][]) => [H, ...rows];
const ctx = (over: Partial<TransportImportContext> = {}): TransportImportContext => ({
  session: { name: "2026-27", startDate: "2026-04-01", endDate: "2027-03-31", closed: false },
  enrollments: new Map([
    ["STU1", { studentId: "s1", status: "ACTIVE", enrolledOn: "2026-04-01" }],
    ["STU2", { studentId: "s2", status: "ACTIVE", enrolledOn: "2026-06-10" }],
    ["STU3", { studentId: "s3", status: "LEFT", enrolledOn: "2026-04-01" }],
    ["STU4", { studentId: "s4", status: "ACTIVE", enrolledOn: "2026-04-01" }],
  ]),
  hasTransport: new Set(["s4"]),
  routes: [
    { id: "r1", code: "R1", isActive: true, limit: 1, taken: { PICKUP: 0, DROP: 0 }, stops: [{ id: "st1", name: "Main Gate", isActive: true }, { id: "st2", name: "Old stop", isActive: false }] },
    { id: "r2", code: "R2", isActive: false, limit: 30, taken: { PICKUP: 0, DROP: 0 }, stops: [] },
    { id: "r3", code: "R3", isActive: true, limit: 0, taken: { PICKUP: 0, DROP: 0 }, stops: [{ id: "st3", name: "Bazaar", isActive: true }] },
  ],
  ...over,
});
const msgs = (rows: string[][], c = ctx()) => planTransportImport(rows, c).problems.map((p) => `${p.row}:${p.message}`);

describe("planTransportImport", () => {
  it("plans rows; default start = later of session start and joining; skips students who already have transport", () => {
    const p = planTransportImport(t(["stu1", "r 1", "main  gate", "Pick-up", ""], ["STU2", "R1", "Main Gate", "drop", ""], ["STU4", "R1", "Main Gate", "Both", ""]), ctx());
    expect(p.problems).toEqual([]);
    expect(p.allocations).toEqual([
      { row: 2, studentId: "s1", routeId: "r1", stopId: "st1", mode: "PICKUP", startOn: "2026-04-01" },
      { row: 3, studentId: "s2", routeId: "r1", stopId: "st1", mode: "DROP", startOn: "2026-06-10" },
    ]);
    expect(p.counts).toEqual({ rows: 3, allocations: 2, skipped: 1 });
  });
  it("counts seats cumulatively over the file (O6 hard block)", () => {
    expect(msgs(t(["STU1", "R1", "Main Gate", "Both", ""], ["STU2", "R1", "Main Gate", "Pick-up", ""]))).toEqual([expect.stringMatching(/^3:Route R1 is full for pick-up \(1 seats\)/)]);
  });
  it("refuses every rule createAllocation refuses", () => {
    const out = msgs(
      t(
        ["STU9", "R1", "Main Gate", "Both", ""],
        ["STU3", "R1", "Main Gate", "Both", ""],
        ["STU1", "R9", "Main Gate", "Both", ""],
        ["STU2", "R2", "x", "Both", ""],
      ),
    );
    expect(msgs(t(["STU1", "R1", "Old stop", "Both", ""]))[0]).toMatch(/no active stop/);
    expect(out).toEqual([expect.stringMatching(/^2:No student STU9/), expect.stringMatching(/^3:.*not currently enrolled/), expect.stringMatching(/^4:No route R9/), expect.stringMatching(/^5:Route R2 is inactive/)]);
    expect(msgs(t(["STU1", "R1", "Main Gate", "Sometimes", ""]))[0]).toMatch(/Mode must be/);
    expect(msgs(t(["STU1", "R1", "Main Gate", "Both", "01/05/2026"]))[0]).toMatch(/date like/);
    expect(msgs(t(["STU1", "R1", "Main Gate", "Both", "2027-04-01"]))[0]).toMatch(/inside 2026-27/);
    expect(msgs(t(["STU2", "R1", "Main Gate", "Both", "2026-05-01"]))[0]).toMatch(/before student STU2 joined/);
    expect(msgs(t(["STU1", "R3", "Bazaar", "Both", ""]))[0]).toMatch(/no vehicle/);
    expect(msgs(t(["STU1", "R1", "Main Gate", "Drop", ""], ["stu1", "R1", "Main Gate", "Drop", ""]))[0]).toMatch(/also on row 2/);
  });
  it("a closed session, a bad header, an empty file; batches plan only their rows", () => {
    expect(planTransportImport(t(["STU1", "R1", "Main Gate", "Both", ""]), ctx({ session: { name: "x", startDate: "2026-04-01", endDate: "2027-03-31", closed: true } })).fileProblem).toMatch(/closed/);
    expect(planTransportImport([["Student ID"]], ctx()).fileProblem).toMatch(/Missing columns: Route Code, Stop, Mode/);
    expect(planTransportImport(t(), ctx()).fileProblem).toMatch(/no rows/);
    const p = planTransportImport(t(["STU1", "R1", "Main Gate", "Both", ""], ["STU2", "R1", "Main Gate", "Both", ""]), ctx({ onlyRows: new Set([3]) }));
    expect(p.allocations.map((a) => a.row)).toEqual([3]);
  });
  it("lookups and example", () => {
    const l = transportImportLookups(t(["stu1", "R1", "a", "Both", ""], ["STU1", "R1", "a", "Both", ""]));
    expect(l.codes).toEqual(["STU1"]);
    expect(l.rowNos).toEqual([2, 3]);
    expect(TRANSPORT_IMPORT_EXAMPLE).toHaveLength(H.length);
  });
});

function roleCtx(roleKey: string, extra: Partial<AuthContext> = {}): AuthContext {
  const role = ROLES.find((r) => r.key === roleKey)!;
  const rows = role.grants.map(normalizeGrant).map((g) => ({ roleKey, isSystem: !!role.isSystem, permissionKey: g.key, scope: g.scope }));
  return { userId: "u", username: "u", displayName: "U", roleKeys: [roleKey], sessionId: "s", isSuperAdmin: roleKey === "SUPER_ADMIN", permissions: buildPermissionMap(rows), ...extra };
}
describe("who may import transport (transport.manage + transport.assign at ALL, never portal)", () => {
  for (const r of ROLES.filter((x) => !canImportTransport(roleCtx(x.key)))) {
    it(`${r.key}: refused before any database access`, async () => {
      const c = roleCtx(r.key);
      await expect(transportImportTemplate(c, "csv")).rejects.toThrow();
      await expect(previewTransportImport(c, { sessionId: "x", bytes: new Uint8Array(), fileName: "a.csv" })).rejects.toThrow();
      await expect(confirmTransportImport(c, { sessionId: "x", digest: "0".repeat(64), bytes: new Uint8Array(), fileName: "a.csv" })).rejects.toThrow();
    });
  }
  it("importers hold both permissions; a portal account never", () => {
    const importers = ROLES.filter((r) => canImportTransport(roleCtx(r.key))).map((r) => r.key);
    expect(importers).toContain("SUPER_ADMIN");
    for (const k of importers) expect(canImportTransport(roleCtx(k, { portal: {} as never }))).toBe(false);
  });
});
