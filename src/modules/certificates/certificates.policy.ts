import { ForbiddenError } from "@/lib/errors";
import { hasPermission, scopeFor, type AuthContext } from "@/lib/rbac/authorize";

/**
 * Certificates (O20): `certificate.prepare` (School Admin, Admission Officer) prepares drafts; `certificate.issue`
 * (Principal, Vice Principal; Super Admin) prepares, issues, cancels, duplicates and downloads. Honoured at ALL only,
 * never for a portal account (a parent never sees the register).
 */
const at = (ctx: AuthContext, p: "certificate.prepare" | "certificate.issue") => !ctx.portal && hasPermission(ctx, p) && scopeFor(ctx, p) === "ALL";

export const canIssueCertificates = (ctx: AuthContext) => at(ctx, "certificate.issue");
export const canPrepareCertificates = (ctx: AuthContext) => at(ctx, "certificate.prepare") || canIssueCertificates(ctx);

export function assertCanPrepare(ctx: AuthContext): void {
  if (!canPrepareCertificates(ctx)) throw new ForbiddenError();
}
export function assertCanIssue(ctx: AuthContext): void {
  if (!canIssueCertificates(ctx)) throw new ForbiddenError();
}
