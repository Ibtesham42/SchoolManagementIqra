import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { buildPermissionMap, type AuthContext } from "@/lib/rbac/authorize";
import { normalizeGrant, ROLES, type Scope } from "@/lib/rbac/catalog";
import { notificationTarget } from "@/modules/notifications/notifications.service";
import { countStaffUnread, isStaffLink, listStaffNotifications, openStaffNotification, STAFF_KEY_PERMISSION, staffNotificationPermission } from "@/modules/notifications/notifications.staff";
import { reachedThreshold } from "@/modules/transport/transport-rules";

/** Phase 7A-M3 — staff inbox and the daily alerts step, offline (PHASE_7_PLAN §2.5; acceptance list 7A-M3). */
const ROOT = join(__dirname, "..", "..");
const read = (...p: string[]) => readFileSync(join(ROOT, ...p), "utf8").split(String.fromCharCode(13)).join("");

function ctxWith(grants: [string, Scope][], portal = false): AuthContext {
  const rows = grants.map(([permissionKey, scope]) => ({ roleKey: "R", isSystem: false, permissionKey, scope }));
  const ctx = { userId: "u", username: "u", displayName: "U", roleKeys: ["R"], sessionId: "s", isSuperAdmin: false, permissions: buildPermissionMap(rows) } as AuthContext;
  return portal ? ({ ...ctx, portal: { kind: "GUARDIAN", guardianId: "g", studentId: null, children: [] } } as unknown as AuthContext) : ctx;
}

describe("keys: a portal key never renders in the ERP and a staff key never renders in the portal", () => {
  const STAFF_KEYS = ["vehdoc:d1:30", "crewlic:c1:2027-01-01:7"];
  const PORTAL_KEYS = ["absence:s1:2026-11-24", "result:s1:e1", "receipt:s1:r1", "receipt-cancel:s1:r1", "claim:s1:c1", "notice:n1"];
  it("staff keys are unknown to the portal (hidden there)", () => {
    for (const k of STAFF_KEYS) expect(notificationTarget(k)).toBeNull();
  });
  it("portal keys have no staff permission (hidden in the ERP)", () => {
    for (const k of PORTAL_KEYS) expect(staffNotificationPermission(k)).toBeNull();
  });
  it("staff prefixes map to transport.read; malformed keys map to nothing", () => {
    expect(staffNotificationPermission("vehdoc:d1:30")).toBe("transport.read");
    expect(staffNotificationPermission("crewlic:c1:2027-01-01:0")).toBe("transport.read");
    for (const k of [null, "", "vehdoc", "vehdoc:", "toString:x", "__proto__:x", "constructor:x"]) expect(staffNotificationPermission(k)).toBeNull();
    // No staff prefix collides with a portal prefix.
    for (const p of Object.keys(STAFF_KEY_PERMISSION)) expect(["absence", "result", "receipt", "receipt-cancel", "claim", "notice"]).not.toContain(p);
  });
});

describe("links: staff rows link to ERP paths only", () => {
  it.each([["/erp/transport/vehicles/abc#documents", true], ["/erp/transport/crew/abc", true], ["/portal/inbox", false], ["https://evil.example/erp/x", false], ["//evil.example", false], ["/erp/../portal", false], ["/erp/x?y=1", false], ["/erp/x#Bad Fragment", false]])("%s → %s", (link, ok) => {
    expect(isStaffLink(link)).toBe(ok);
  });
});

describe("read-time re-check and portal refusal (before any database access)", () => {
  it("portal contexts: list / open refused, unread count 0", async () => {
    const ctx = ctxWith([["transport.read", "ALL"]], true);
    await expect(listStaffNotifications(ctx)).rejects.toMatchObject({ name: "NotFoundError" });
    await expect(openStaffNotification(ctx, "n1")).rejects.toMatchObject({ name: "NotFoundError" });
    await expect(countStaffUnread(ctx)).resolves.toBe(0);
  });
  it("the service filters rows by the key's permission at ALL (source)", () => {
    const src = read("src", "modules", "notifications", "notifications.staff.ts");
    expect(src).toMatch(/hasPermission\(ctx, p\) && scopeFor\(ctx, p\) === "ALL"/);
    for (const fn of ["listStaffNotifications", "countStaffUnread", "openStaffNotification", "markAllStaffNotificationsRead"]) {
      const body = src.slice(src.indexOf(`export async function ${fn}`));
      expect(body.slice(0, 900), fn).toMatch(/staffRowVisible\(ctx, /);
    }
  });
  it("every seeded role with transport.read at ALL would see transport alerts; others wouldn't", () => {
    for (const role of ROLES) {
      const grants = role.grants.map(normalizeGrant).map((g) => [g.key, g.scope] as [string, Scope]);
      const ctx = ctxWith(grants);
      const holds = grants.some(([k, s]) => k === "transport.read" && s === "ALL");
      const p = staffNotificationPermission("vehdoc:d1:30")!;
      expect(ctx.permissions.get(p)?.has("ALL") ?? false, role.key).toBe(holds);
    }
  });
});

describe("daily alerts: one alert per threshold (dedupe key carries the threshold)", () => {
  it("thresholds 30 / 7 / 0: 40 → none, 30..8 → 30, 7..1 → 7, 0 → 0, expired → 0", () => {
    const at = (d: number) => reachedThreshold(d, [30, 7, 0]);
    expect(at(40)).toBeNull();
    expect([30, 20, 8].map(at)).toEqual([30, 30, 30]);
    expect([7, 3, 1].map(at)).toEqual([7, 7, 7]);
    expect(at(0)).toBe(0);
    expect(at(-5)).toBe(0);
  });
  it("keys: vehdoc:<doc>:<threshold>; crewlic:<crew>:<expiresOn>:<threshold>; ERP links; no numbers in the text (source)", () => {
    const src = read("src", "modules", "transport", "transport-alerts.service.ts");
    expect(src).toContain("key: `vehdoc:${d.id}:${t}`");
    expect(src).toContain("key: `crewlic:${c.id}:${expires}:${t}`");
    expect(src).toContain("link: `/erp/transport/vehicles/${d.vehicle.id}#documents`");
    expect(src).not.toMatch(/licenceNo|\.number\b/);
    expect(src).toMatch(/permissionHolderIdsTx\(prisma, "transport\.read"\)/);
    expect(src).toMatch(/take: TAKE/);
  });
  it("KI-115: sent stages are skipped; markers are written only after delivery and only when someone received it (source)", () => {
    const src = read("src", "modules", "transport", "transport-alerts.service.ts");
    const skip = src.indexOf("!sent.has(i.key)");
    const deliver = src.indexOf("await deliverStaff(recipients.slice("); // 7A-M6: one call per group of recipients
    const mark = src.indexOf("if (recipients.length) await markStaffAlertsSent(fresh");
    expect(skip).toBeGreaterThan(0);
    expect(deliver).toBeGreaterThan(skip);
    expect(mark).toBeGreaterThan(deliver);
    // The retention cleanup never touches the markers.
    expect(read("src", "lib", "maintenance.ts")).not.toMatch(/staffAlertMarker/);
  });
  it("recipients are staff accounts holding the permission at ALL (source)", () => {
    const src = read("src", "modules", "identity", "permission-holders.tx.ts");
    expect(src).toMatch(/guardianId: null,\s*studentId: null/);
    expect(src).toMatch(/scope: "ALL"/);
    expect(src).toMatch(/isActive: true,\s*deletedAt: null/);
  });
});

describe("cron route", () => {
  it("refuses a request without the CRON_SECRET bearer before any work (401)", async () => {
    const maintenance = await import("@/lib/maintenance");
    const cleanup = vi.spyOn(maintenance, "runCleanup");
    const { POST } = await import("@/app/api/cron/cleanup/route");
    for (const auth of [undefined, "Bearer wrong", "Basic x"]) {
      const res = await POST(new Request("http://localhost/api/cron/cleanup", { method: "POST", headers: auth ? { authorization: auth } : {} }));
      expect(res.status).toBe(401);
    }
    expect(cleanup).not.toHaveBeenCalled();
  });
  it("alerts run after the cleanup and can't hide its result (source)", () => {
    const src = read("src", "app", "api", "cron", "cleanup", "route.ts");
    expect(src.indexOf("runCleanup()")).toBeLessThan(src.indexOf("runTransportDailyAlerts()"));
    expect(src.indexOf("runTransportDailyAlerts()")).toBeLessThan(src.indexOf("runLibraryDailyAlerts()"));
    expect(src.indexOf("runLibraryDailyAlerts()")).toBeLessThan(src.indexOf("runInventoryDailyAlerts()"));
    expect(src.indexOf("runInventoryDailyAlerts()")).toBeLessThan(src.indexOf("runSchoolDocsDailyAlerts()"));
    // Each step defaults to "failed" and is caught on its own (7B-M5, 7D): one failing never hides the cleanup or the others.
    expect(src).toMatch(/\{ transport: "failed", library: "failed", inventory: "failed", schooldocs: "failed" \}/);
    expect(src.match(/\} catch \(e\) \{/g)?.length).toBeGreaterThanOrEqual(3);
  });
});
