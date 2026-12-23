import type { ReactNode } from "react";
import Link from "next/link";
import { Bell, LogOut } from "lucide-react";
import { requireAuth } from "@/lib/auth/context";
import { hasPermission, scopeFor } from "@/lib/rbac/authorize";
import { logoutAction } from "@/app/(auth)/login/actions";
import { BottomNav, SidebarNav } from "@/components/erp/erp-nav";
import { Button } from "@/components/ui/button";
import { visibleNavItems } from "@/components/erp/nav-items";
import { countStaffUnread } from "@/modules/notifications/notifications.staff";

export const metadata = { robots: { index: false } };

export default async function ErpLayout({ children }: { children: ReactNode }) {
  // Pages enforce the forced password change themselves (requireAuth); the layout only needs a session.
  const ctx = await requireAuth({ allowPendingPasswordChange: true });
  // While a password change is pending, hasPermission() is false, so only always-visible items show.
  // After the change, changePasswordAction re-renders this layout (B5, KI-052).
  const items = visibleNavItems((p) => hasPermission(ctx, p), (p) => scopeFor(ctx, p));
  // Phase 7A-M3: staff alerts. The unread count renders on navigation only — never polled (plan §2.5). A pending
  // password change holds no permissions, so it counts 0.
  const unread = await countStaffUnread(ctx);

  return (
    <div className="min-h-dvh bg-muted/40 lg:grid lg:grid-cols-[16rem_1fr]">
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-lg focus:bg-background focus:px-4 focus:py-3 focus:shadow"
      >
        Skip to main content
      </a>
      <aside className="erp-side hidden border-r bg-background text-foreground lg:block">
        <SidebarNav items={items} />
      </aside>

      <div className="flex min-h-dvh min-w-0 flex-col">
        <header className="sticky top-0 z-10 flex items-center justify-between gap-3 border-b bg-background/95 px-4 py-2 backdrop-blur">
          <span className="truncate text-sm font-medium">{ctx.displayName}</span>
          <div className="flex shrink-0 items-center gap-1">
            <Link href="/erp/inbox" aria-label={unread > 0 ? `Alerts, ${unread} unread` : "Alerts"} className="relative inline-flex size-11 items-center justify-center rounded-lg hover:bg-muted">
              <Bell className="size-5" aria-hidden="true" />
              {unread > 0 && <span className="absolute top-1 right-1 min-w-5 rounded-full bg-primary px-1 text-center text-xs font-semibold text-primary-foreground">{unread > 99 ? "99+" : unread}</span>}
            </Link>
            <form action={logoutAction}>
              <Button type="submit" variant="ghost" className="min-h-11">
                <LogOut aria-hidden="true" />
                Sign out
              </Button>
            </form>
          </div>
        </header>
        <main id="main" tabIndex={-1} className="flex-1 px-4 py-6 pb-24 outline-none lg:px-8 lg:pb-8">{children}</main>
        <BottomNav items={items} />
      </div>
    </div>
  );
}
