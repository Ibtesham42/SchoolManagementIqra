import { hasPermission, type AuthContext } from "@/lib/rbac/authorize";
import { requiredToEdit } from "@/modules/cms/cms.rules";

/** Phase 8B-M3 — what the signed-in staff member may do on the website screens (cosmetic; the services enforce it). */
export function websiteAccess(ctx: AuthContext) {
  const staff = !ctx.portal;
  const read = staff && hasPermission(ctx, "cms.read");
  const edit = read && hasPermission(ctx, "cms.edit");
  const publish = read && hasPermission(ctx, "cms.publish");
  return {
    read,
    edit,
    publish,
    /** Editing something already published or archived also needs cms.publish (requiredToEdit). */
    canEdit: (status: string) => read && requiredToEdit(status).every((p) => hasPermission(ctx, p)),
  };
}
