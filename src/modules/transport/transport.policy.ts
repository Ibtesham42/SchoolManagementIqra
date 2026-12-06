import { ForbiddenError } from "@/lib/errors";
import { hasPermission, scopeFor, type AuthContext } from "@/lib/rbac/authorize";

/**
 * Phase 7A transport access (PHASE_7_PLAN.md §4, §11). Every transport permission is honoured at ALL only (the fees
 * `holdsAll` precedent): a custom role given a narrower scope gets nothing. Portal accounts never pass (no portal role
 * holds a transport permission; 7G adds portal reads later, through their own functions).
 */
type TransportPermission = "transport.read" | "transport.manage" | "transport.assign";

export const holdsAll = (ctx: AuthContext, key: TransportPermission) => !ctx.portal && hasPermission(ctx, key) && scopeFor(ctx, key) === "ALL";

/** Read screens: readers, and managers / assigners (who always see what they change). */
export const canReadTransport = (ctx: AuthContext) => holdsAll(ctx, "transport.read") || holdsAll(ctx, "transport.manage") || holdsAll(ctx, "transport.assign");
export const canManageTransport = (ctx: AuthContext) => holdsAll(ctx, "transport.manage");
export const canAssignTransport = (ctx: AuthContext) => holdsAll(ctx, "transport.assign");
/** Licence numbers and scans are personal data (O8): full only for transport.manage. */
export const canSeeLicence = (ctx: AuthContext) => canManageTransport(ctx);

export function assertTransportRead(ctx: AuthContext): void {
  if (!canReadTransport(ctx)) throw new ForbiddenError();
}
export function assertTransportManage(ctx: AuthContext): void {
  if (!canManageTransport(ctx)) throw new ForbiddenError();
}
export function assertTransportAssign(ctx: AuthContext): void {
  if (!canAssignTransport(ctx)) throw new ForbiddenError();
}
