import type { ReactNode } from "react";
import Link from "next/link";
import { Bell, LogOut } from "lucide-react";
import { Button } from "@/components/ui/button";
import { BottomNav, CurrentSection, RevealActiveTab, SidebarNav } from "./erp-nav";
import type { NavItem } from "./nav-items";

const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join("");

/** The frame around every ERP page: sidebar (≥ lg) or bottom bar, and the top bar. Presentation only; the layout authorizes. */
export function ErpShell({
  schoolName,
  displayName,
  unread,
  items,
  signOut,
  children,
}: {
  schoolName: string;
  displayName: string;
  unread: number;
  items: NavItem[];
  signOut: () => Promise<void>;
  children: ReactNode;
}) {
  return (
    <div className="erp min-h-dvh bg-canvas text-foreground lg:grid lg:grid-cols-[16rem_minmax(0,1fr)]">
      <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-lg focus:bg-background focus:px-4 focus:py-3 focus:shadow">
        Skip to main content
      </a>
      <aside className="erp-side hidden bg-background text-foreground lg:block">
        <SidebarNav items={items} schoolName={schoolName} />
      </aside>

      <div className="flex min-h-dvh min-w-0 flex-col">
        <header className="sticky top-0 z-10 flex min-h-14 items-center justify-between gap-3 border-b bg-background/95 px-4 backdrop-blur lg:px-8">
          <p className="min-w-0 truncate text-sm font-semibold">
            <span className="lg:hidden">{schoolName}</span>
            <span className="hidden lg:inline">
              <CurrentSection items={items} />
            </span>
          </p>
          <div className="flex shrink-0 items-center gap-1">
            <Link href="/erp/inbox" aria-label={unread > 0 ? `Alerts, ${unread} unread` : "Alerts"} className="relative inline-flex size-11 items-center justify-center rounded-lg hover:bg-muted">
              <Bell className="size-5" aria-hidden="true" />
              {unread > 0 && <span className="absolute top-1 right-1 min-w-5 rounded-full bg-destructive px-1 text-center text-xs font-semibold text-white">{unread > 99 ? "99+" : unread}</span>}
            </Link>
            <Link href="/erp/account" className="inline-flex min-h-11 min-w-11 items-center justify-center gap-2 rounded-lg px-1.5 text-sm font-medium hover:bg-muted">
              <span className="grid size-8 shrink-0 place-items-center rounded-full bg-primary text-xs font-semibold text-primary-foreground" aria-hidden="true">
                {initials(displayName) || "?"}
              </span>
              <span className="sr-only max-w-40 truncate md:not-sr-only">{displayName}</span>
              <span className="sr-only">, my account</span>
            </Link>
            <form action={signOut}>
              <Button type="submit" variant="ghost" className="min-h-11 min-w-11 px-2">
                <LogOut aria-hidden="true" />
                <span className="sr-only sm:not-sr-only">Sign out</span>
              </Button>
            </form>
          </div>
        </header>
        <main id="main" tabIndex={-1} className="flex-1 px-4 py-5 pb-24 outline-none sm:px-6 sm:py-6 lg:px-8 lg:pb-10">
          {children}
        </main>
        <RevealActiveTab />
        <BottomNav items={items} />
      </div>
    </div>
  );
}
