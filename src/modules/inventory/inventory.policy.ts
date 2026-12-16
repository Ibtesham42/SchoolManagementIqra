import { ForbiddenError } from "@/lib/errors";
import { hasPermission, scopeFor, type AuthContext } from "@/lib/rbac/authorize";

/**
 * Inventory (PHASE_7_PLAN §4, O18, O35): read `inventory.read` (School Admin, Principal, VP); stock, assets and masters
 * `inventory.manage` (School Admin); disposal decisions `inventory.approve` (Principal). Honoured at ALL only, never
 * for a portal account. Holders of manage / approve also read.
 */
type Key = "inventory.read" | "inventory.manage" | "inventory.approve";
const at = (ctx: AuthContext, k: Key) => !ctx.portal && hasPermission(ctx, k) && scopeFor(ctx, k) === "ALL";

export const canManageInventory = (ctx: AuthContext) => at(ctx, "inventory.manage");
export const canApproveDisposals = (ctx: AuthContext) => at(ctx, "inventory.approve");
export const canReadInventory = (ctx: AuthContext) => at(ctx, "inventory.read") || canManageInventory(ctx) || canApproveDisposals(ctx);

export function assertInventoryRead(ctx: AuthContext): void {
  if (!canReadInventory(ctx)) throw new ForbiddenError();
}
export function assertInventoryManage(ctx: AuthContext): void {
  if (!canManageInventory(ctx)) throw new ForbiddenError();
}
export function assertDisposalApprove(ctx: AuthContext): void {
  if (!canApproveDisposals(ctx)) throw new ForbiddenError();
}
