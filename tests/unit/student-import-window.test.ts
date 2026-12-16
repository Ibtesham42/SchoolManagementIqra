import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { buildPermissionMap, type AuthContext } from "@/lib/rbac/authorize";
import { normalizeGrant, ROLES } from "@/lib/rbac/catalog";
import { IMPORT_WINDOW_MINUTES, importWindowProblem } from "@/modules/students/student-import.rules";
import { canManageImportWindow, closeImportWindow, openImportWindow, openImportWindowSchema } from "@/modules/students/student-import.service";

/**
 * Owner decision 2026-12-15 — the time-limited Super Admin switch for the student import (ADR-059): expiry, who may
 * open / close it, the same-person rule, and that the import checks it inside its transaction.
 */
function roleCtx(roleKey: string, extra: Partial<AuthContext> = {}): AuthContext {
  const role = ROLES.find((r) => r.key === roleKey)!;
  const rows = role.grants.map(normalizeGrant).map((g) => ({ roleKey, isSystem: !!role.isSystem, permissionKey: g.key, scope: g.scope }));
  return { userId: `u-${roleKey}`, username: "u", displayName: "U", roleKeys: [roleKey], sessionId: "s", isSuperAdmin: roleKey === "SUPER_ADMIN", permissions: buildPermissionMap(rows), ...extra };
}
const t0 = new Date("2026-12-15T10:00:00.000Z");
const mins = (n: number) => new Date(t0.getTime() + n * 60_000);
const win = (over: Partial<{ openedById: string; expiresAt: Date; closedAt: Date | null }> = {}) => ({ id: "w1", openedById: "sa-1", expiresAt: mins(IMPORT_WINDOW_MINUTES), closedAt: null, ...over });

describe("importWindowProblem", () => {
  it("no window, a closed window or an expired one → the normal two-person approval applies", () => {
    expect(importWindowProblem(null, "u2", t0)).toMatch(/closed.*two-person approval/);
    expect(importWindowProblem(win({ closedAt: mins(5) }), "u2", mins(6))).toMatch(/closed/);
    expect(importWindowProblem(win(), "u2", mins(IMPORT_WINDOW_MINUTES))).toMatch(/closed/); // expires AT 30:00
    expect(importWindowProblem(win(), "u2", mins(45))).toMatch(/closed/);
  });
  it("open: another person may import; the Super Admin who opened it may not", () => {
    expect(importWindowProblem(win(), "u2", mins(29.9))).toBeNull();
    expect(importWindowProblem(win(), "sa-1", mins(1))).toMatch(/another person must run the import/);
  });
  it("lasts exactly 30 minutes", () => {
    expect(IMPORT_WINDOW_MINUTES).toBe(30);
  });
});

describe("who may open or close the window", () => {
  for (const r of ROLES.filter((x) => x.key !== "SUPER_ADMIN")) {
    it(`${r.key}: refused before any database access`, async () => {
      const c = roleCtx(r.key);
      expect(canManageImportWindow(c)).toBe(false);
      await expect(openImportWindow(c, { reason: "Go-live load of the 2026 register" })).rejects.toThrow(/Only a Super Admin/);
      await expect(closeImportWindow(c, { id: "w1" })).rejects.toThrow(/Only a Super Admin/);
    });
  }
  it("a Super Admin may; never through a portal account", () => {
    expect(canManageImportWindow(roleCtx("SUPER_ADMIN"))).toBe(true);
    expect(canManageImportWindow(roleCtx("SUPER_ADMIN", { portal: {} as never }))).toBe(false);
  });
  it("a reason is mandatory: 10–500 characters after trimming", async () => {
    expect(openImportWindowSchema.safeParse({ reason: "   short   " }).success).toBe(false);
    expect(openImportWindowSchema.safeParse({ reason: "x".repeat(501) }).success).toBe(false);
    expect(openImportWindowSchema.safeParse({}).success).toBe(false);
    expect(openImportWindowSchema.parse({ reason: "  Go-live   load of the register " }).reason).toBe("Go-live load of the register");
    // Code points, as the CHECK's char_length: 250 emoji (500 UTF-16 units) pass; 501 code points don't.
    expect(openImportWindowSchema.safeParse({ reason: "😀".repeat(250) }).success).toBe(true);
    expect(openImportWindowSchema.safeParse({ reason: "😀".repeat(501) }).success).toBe(false);
    await expect(openImportWindow(roleCtx("SUPER_ADMIN"), { reason: "short" })).rejects.toThrow();
  });
});

describe("the import checks the window inside its transaction (source)", () => {
  const src = readFileSync(new URL("../../src/modules/students/student-import.service.ts", import.meta.url), "utf8");
  const confirm = src.slice(src.indexOf("export async function confirmStudentImport"));
  it("locks the open window FOR SHARE before any write, refuses the opener, and re-checks before commit", () => {
    const lockAt = confirm.indexOf('openWindow(tx, "share")');
    expect(lockAt).toBeGreaterThan(-1);
    expect(lockAt).toBeLessThan(confirm.indexOf("writeTx(tx"));
    expect(confirm).toContain("window.opened_by_id === ctx.userId");
    expect(confirm.indexOf("AS open FROM student_import_window WHERE id = ${window.id}")).toBeGreaterThan(confirm.indexOf("writeTx(tx"));
    // Review: the WALL clock — now() is frozen at the start of the transaction, so a commit-time re-check with it is a no-op.
    expect(confirm).toContain("expires_at > clock_timestamp()) AS open");
    expect(src).toMatch(/WHERE closed_at IS NULL AND expires_at > clock_timestamp\(\)/);
    expect(src).not.toMatch(/expires_at > now\(\)/);
  });
  it("a window counts only while its opener is still an active Super Admin (no forced password change)", () => {
    expect(confirm.indexOf("openerStillAuthorized(tx, found.opened_by_id)")).toBeLessThan(confirm.indexOf("writeTx(tx"));
    const fn = src.slice(src.indexOf("async function openerStillAuthorized"), src.indexOf("/** The window open right now"));
    for (const part of ["u.is_active", "u.deleted_at IS NULL", "NOT u.must_change_password", "r.key = 'SUPER_ADMIN' AND r.is_system"]) expect(fn).toContain(part);
  });
  it("the audit of an import names the window, both people, the reason, the times and the batch", () => {
    for (const k of ["batchId", "windowId", "windowOpenedById", "importedById", "windowReason", "windowOpenedAt", "windowExpiresAt"]) expect(confirm).toContain(k);
    expect(src).toContain('action: "student.import_window.open"');
    expect(src).toContain('action: "student.import_window.close"');
    expect(src).toContain("importBatchId: batchId");
  });
});
