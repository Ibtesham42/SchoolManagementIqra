import { ForbiddenError } from "@/lib/errors";
import { hasPermission, scopeFor, type AuthContext } from "@/lib/rbac/authorize";

/**
 * Internal events (PHASE_7_PLAN §4, O28, ADR-057) — staff-only by construction (no portal function exists):
 * - manage: `event.manage` at ALL (School Admin, Principal);
 * - list every event: `event.manage` or `academic.read` at ALL;
 * - every staff account linked to an employee sees its OWN duties (and the events they belong to).
 */
const at = (ctx: AuthContext, k: "event.manage" | "academic.read") => !ctx.portal && hasPermission(ctx, k) && scopeFor(ctx, k) === "ALL";

export const canManageEvents = (ctx: AuthContext) => at(ctx, "event.manage");
export const canListEvents = (ctx: AuthContext) => canManageEvents(ctx) || at(ctx, "academic.read");
/** The employee whose duties this account sees (null for portal accounts, unlinked accounts, or a pending password change). */
export const ownEmployeeId = (ctx: AuthContext): string | null => (!ctx.portal && !ctx.mustChangePassword && ctx.employeeId ? ctx.employeeId : null);

export function assertEventsManage(ctx: AuthContext): void {
  if (!canManageEvents(ctx)) throw new ForbiddenError();
}
export function assertEventsList(ctx: AuthContext): void {
  if (!canListEvents(ctx)) throw new ForbiddenError();
}
