import { ForbiddenError } from "@/lib/errors";
import { hasPermission, scopeFor, type AuthContext } from "@/lib/rbac/authorize";

/**
 * Phase 7B library access (PHASE_7_PLAN.md §4; owner 2026-12-09: the three existing permissions, no new ones, no grant
 * changes). Honoured at ALL only (the transport / fees `holdsAll` precedent): the Student role's `library.read` SELF is
 * the 7G portal grant and opens nothing here; portal accounts never pass.
 *   library.read   — the catalogue: categories, books, copies and their status. Never borrower names (M3+).
 *   library.manage — categories, books, copies, accession numbers, legacy import (and, later, rules, blocks, waivers).
 *   library.issue  — the issue / return desk (M3); reads the catalogue to find copies.
 */
type LibraryPermission = "library.read" | "library.manage" | "library.issue";

export const holdsAll = (ctx: AuthContext, key: LibraryPermission) => !ctx.portal && hasPermission(ctx, key) && scopeFor(ctx, key) === "ALL";

export const canReadLibrary = (ctx: AuthContext) => holdsAll(ctx, "library.read") || holdsAll(ctx, "library.manage") || holdsAll(ctx, "library.issue");
export const canManageLibrary = (ctx: AuthContext) => holdsAll(ctx, "library.manage");
export const canIssueLibrary = (ctx: AuthContext) => holdsAll(ctx, "library.issue");

export function assertLibraryRead(ctx: AuthContext): void {
  if (!canReadLibrary(ctx)) throw new ForbiddenError();
}
export function assertLibraryManage(ctx: AuthContext): void {
  if (!canManageLibrary(ctx)) throw new ForbiddenError();
}
export function assertLibraryIssue(ctx: AuthContext): void {
  if (!canIssueLibrary(ctx)) throw new ForbiddenError();
}

/** Phase 7B-M3: the desk, overdue list and fines register show borrower names — `library.issue` or `library.manage` (ALL), never `library.read` alone. */
export const canUseDesk = (ctx: AuthContext) => holdsAll(ctx, "library.issue") || holdsAll(ctx, "library.manage");
export function assertDeskRead(ctx: AuthContext): void {
  if (!canUseDesk(ctx)) throw new ForbiddenError();
}
