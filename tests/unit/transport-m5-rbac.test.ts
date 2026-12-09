import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ForbiddenError } from "@/lib/errors";
import { buildPermissionMap, hasPermission, type AuthContext } from "@/lib/rbac/authorize";
import { normalizeGrant, ROLES } from "@/lib/rbac/catalog";
import { endLeaverAllocations } from "@/modules/transport/allocations.service";
import { confirmRollover, previewRollover, rolloverSessions } from "@/modules/transport/rollover.service";
import { canReconcileTransport, exportTransportReport, resyncStudentTransportCharges, transportReconciliation, transportUtilization } from "@/modules/transport/transport-reports.service";
import { canAssignTransport, canManageTransport, canReadTransport } from "@/modules/transport/transport.policy";
import { endLeaversSchema, rolloverSchema, transportReportQuerySchema, TRANSPORT_REPORTS } from "@/modules/transport/transport.schemas";

/** Phase 7A-M5: who may roll over, end leavers, read / export reports and reconcile — refused before the database. */
function roleCtx(roleKey: string): AuthContext {
  const role = ROLES.find((r) => r.key === roleKey)!;
  const rows = role.grants.map(normalizeGrant).map((g) => ({ roleKey, isSystem: !!role.isSystem, permissionKey: g.key, scope: g.scope }));
  return { userId: "u", username: "u", displayName: "U", roleKeys: [roleKey], sessionId: "s", isSuperAdmin: roleKey === "SUPER_ADMIN", permissions: buildPermissionMap(rows) };
}
const custom = (grants: [string, "ALL" | "SELF" | "CHILDREN" | "ASSIGNED"][]): AuthContext => ({
  userId: "u",
  username: "u",
  displayName: "U",
  roleKeys: ["C"],
  sessionId: "s",
  isSuperAdmin: false,
  permissions: buildPermissionMap(grants.map(([k, scope]) => ({ roleKey: "C", isSystem: false, permissionKey: k as never, scope }))),
});
const ID = "c".repeat(24);
const ro = { fromSessionId: ID, toSessionId: `${ID}x`, startOn: null };

describe("7A-M5 RBAC (table-driven over the catalog)", () => {
  it("rollover: transport.manage ALL only", async () => {
    for (const role of ROLES) {
      const ctx = roleCtx(role.key);
      if (canManageTransport(ctx)) continue;
      await expect(previewRollover(ctx, ro), role.key).rejects.toBeInstanceOf(ForbiddenError);
      await expect(confirmRollover(ctx, ro), role.key).rejects.toBeInstanceOf(ForbiddenError);
      await expect(rolloverSessions(ctx), role.key).rejects.toBeInstanceOf(ForbiddenError);
    }
    expect(canManageTransport(roleCtx("TRANSPORT_MANAGER"))).toBe(true);
    expect(canManageTransport(roleCtx("ACCOUNTANT"))).toBe(false);
  });

  it("ending leavers and fixing charges: transport.assign ALL", async () => {
    for (const role of ROLES) {
      const ctx = roleCtx(role.key);
      if (canAssignTransport(ctx)) continue;
      await expect(endLeaverAllocations(ctx, { academicSessionId: ID, items: [{ id: ID, version: 1 }] }), role.key).rejects.toBeInstanceOf(ForbiddenError);
      await expect(resyncStudentTransportCharges(ctx, { studentId: ID, academicSessionId: ID }), role.key).rejects.toBeInstanceOf(ForbiddenError);
    }
  });

  it("reports need transport.read; the reconciliation also transport.manage or fee.report ALL; CSV also export.run", async () => {
    for (const role of ROLES) {
      const ctx = roleCtx(role.key);
      if (!canReadTransport(ctx)) {
        await expect(transportUtilization(ctx, ID), role.key).rejects.toBeInstanceOf(ForbiddenError);
        await expect(transportReconciliation(ctx, ID), role.key).rejects.toBeInstanceOf(ForbiddenError);
      } else if (!canReconcileTransport(ctx)) {
        await expect(transportReconciliation(ctx, ID), role.key).rejects.toBeInstanceOf(ForbiddenError);
      }
      for (const report of TRANSPORT_REPORTS) {
        const refused = !canReadTransport(ctx) || !hasPermission(ctx, "export.run") || (report === "reconciliation" && !canReconcileTransport(ctx));
        if (refused) await expect(exportTransportReport(ctx, { report, academicSessionId: ID }), `${role.key} ${report}`).rejects.toBeInstanceOf(ForbiddenError);
      }
    }
    for (const k of ["TRANSPORT_MANAGER", "ACCOUNTANT", "SUPER_ADMIN"]) expect(canReconcileTransport(roleCtx(k)), k).toBe(true);
    for (const k of ["PARENT", "STUDENT", "LIBRARIAN"]) expect(canReconcileTransport(roleCtx(k)), k).toBe(false);
  });

  it("narrow scopes count for nothing", async () => {
    const ctx = custom([["transport.read", "ALL"], ["fee.report", "CHILDREN"], ["export.run", "ALL"]]);
    expect(canReconcileTransport(ctx)).toBe(false);
    await expect(exportTransportReport(ctx, { report: "reconciliation", academicSessionId: ID })).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("schemas are strict and bounded", () => {
    expect(rolloverSchema.safeParse({ ...ro, extra: 1 }).success).toBe(false);
    expect(transportReportQuerySchema.safeParse({ report: "manifest", academicSessionId: ID }).success).toBe(false);
    const many = Array.from({ length: 201 }, () => ({ id: ID, version: 1 }));
    expect(endLeaversSchema.safeParse({ academicSessionId: ID, items: many }).success).toBe(false);
    expect(endLeaversSchema.safeParse({ academicSessionId: ID, items: [] }).success).toBe(false);
  });

  it("the export route checks origin, session and rate limit before parsing; reports carry no contact or licence data", () => {
    const route = readFileSync(new URL("../../src/app/api/v1/transport/reports/[name]/export/route.ts", import.meta.url), "utf8");
    const order = ["assertSameOrigin(", "getAuthContext()", "enforce(RULES.export", "transportReportQuerySchema.safeParse", "exportTransportReport("].map((s) => route.indexOf(s));
    expect(order.every((i) => i > 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    // Code only (the header comment names what is excluded).
    const svc = readFileSync(new URL("../../src/modules/transport/transport-reports.service.ts", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
    expect(svc).not.toMatch(/phone|dob:|address|licenceNo|licence_no|aadhaar/i);
  });

  it("M6 review L-1: the reconciliation CSV shares the per-user reconciliation limit with the page, enforced before the export runs", () => {
    const route = readFileSync(new URL("../../src/app/api/v1/transport/reports/[name]/export/route.ts", import.meta.url), "utf8");
    const gate = route.indexOf('if (parsed.data.report === "reconciliation") await enforce(RULES.transportReconciliation, ctx.userId)');
    expect(gate).toBeGreaterThan(route.indexOf("transportReportQuerySchema.safeParse"));
    expect(gate).toBeLessThan(route.indexOf("exportTransportReport("));
    const page = readFileSync(new URL("../../src/app/erp/transport/reports/page.tsx", import.meta.url), "utf8");
    expect(page).toContain("enforce(RULES.transportReconciliation, ctx.userId)");
  });
});
