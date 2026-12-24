import type { ReactNode } from "react";
import { requireAuth } from "@/lib/auth/context";
import { hasPermission, scopeFor } from "@/lib/rbac/authorize";
import { logoutAction } from "@/app/(auth)/login/actions";
import { ErpShell } from "@/components/erp/erp-shell";
import { visibleNavItems } from "@/components/erp/nav-items";
import { countStaffUnread } from "@/modules/notifications/notifications.staff";
import { getSchoolName } from "@/modules/settings/settings.public";

export const metadata = { robots: { index: false } };

export default async function ErpLayout({ children }: { children: ReactNode }) {
  // Pages enforce the forced password change themselves (requireAuth); the layout only needs a session.
  const ctx = await requireAuth({ allowPendingPasswordChange: true });
  // While a password change is pending, hasPermission() is false, so only always-visible items show.
  // After the change, changePasswordAction re-renders this layout (B5, KI-052).
  const items = visibleNavItems((p) => hasPermission(ctx, p), (p) => scopeFor(ctx, p));
  // Phase 7A-M3: staff alerts. The unread count renders on navigation only — never polled (plan §2.5). A pending
  // password change holds no permissions, so it counts 0.
  const [unread, schoolName] = await Promise.all([countStaffUnread(ctx), getSchoolName()]);

  return (
    <ErpShell schoolName={schoolName} displayName={ctx.displayName} unread={unread} items={items} signOut={logoutAction}>
      {children}
    </ErpShell>
  );
}
