import { ForbiddenError } from "@/lib/errors";
import { hasPermission, scopeFor, type AuthContext } from "@/lib/rbac/authorize";

/**
 * School documents register (PHASE_7_PLAN §4, O27): read `schooldoc.read` (School Admin, Principal), manage
 * `schooldoc.manage` (School Admin). ALL scope only, never a portal account. Confidential rows: manage only — for
 * everyone else they don't exist (NotFound, in lists and downloads).
 */
const at = (ctx: AuthContext, k: "schooldoc.read" | "schooldoc.manage") => !ctx.portal && hasPermission(ctx, k) && scopeFor(ctx, k) === "ALL";

// Review 7E L3: manage is honoured only together with read (the file layer checks `schooldoc.read`), so a custom
// manage-only role is refused consistently instead of managing rows it can't download.
export const canReadSchoolDocs = (ctx: AuthContext) => at(ctx, "schooldoc.read");
export const canManageSchoolDocs = (ctx: AuthContext) => canReadSchoolDocs(ctx) && at(ctx, "schooldoc.manage");
/** Whether this reader sees confidential rows. */
export const seesConfidential = (ctx: AuthContext) => canManageSchoolDocs(ctx);

export function assertSchoolDocsRead(ctx: AuthContext): void {
  if (!canReadSchoolDocs(ctx)) throw new ForbiddenError();
}
export function assertSchoolDocsManage(ctx: AuthContext): void {
  if (!canManageSchoolDocs(ctx)) throw new ForbiddenError();
}
