import type { prisma, Tx } from "@/lib/db";
import type { PermissionKey } from "@/lib/rbac/catalog";

/**
 * Phase 7A-M3 (PHASE_7_PLAN.md §2.1, §2.5): the staff accounts that hold a permission at ALL — alert recipients.
 * Active, not deleted, not a portal account (no guardian / student link; portal roles never hold staff permissions
 * either, but the account kind is checked on its own), forced password change pending or not (the inbox shows after the
 * change). Bounded (take). Imports nothing from students or HR (plan §2.1 "Watch").
 */
export const MAX_HOLDERS = 500;

export async function permissionHolderIdsTx(db: Tx | typeof prisma, key: PermissionKey, take = MAX_HOLDERS): Promise<string[]> {
  const rows = await db.user.findMany({
    where: {
      isActive: true,
      deletedAt: null,
      guardianId: null,
      studentId: null,
      roles: { some: { role: { permissions: { some: { scope: "ALL", permission: { key } } } } } },
    },
    orderBy: { id: "asc" },
    take: Math.min(Math.max(take, 1), MAX_HOLDERS),
    select: { id: true },
  });
  return rows.map((r) => r.id);
}

/**
 * Phase 7E-M3: the staff account linked to each employee (active, not deleted, not a portal account) — duty notices go
 * to the duty holder's own account only. Employees with no usable account are absent from the map. Bounded.
 */
export async function staffAccountsForEmployeesTx(db: Tx | typeof prisma, employeeIds: readonly string[]): Promise<Map<string, string>> {
  const ids = [...new Set(employeeIds)].slice(0, MAX_HOLDERS);
  if (ids.length === 0) return new Map();
  const rows = await db.user.findMany({ where: { employeeId: { in: ids }, isActive: true, deletedAt: null, guardianId: null, studentId: null }, select: { id: true, employeeId: true } });
  return new Map(rows.filter((r) => r.employeeId).map((r) => [r.employeeId!, r.id]));
}
