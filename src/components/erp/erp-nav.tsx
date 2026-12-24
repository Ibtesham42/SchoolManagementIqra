"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { Award, Bot, Bus, FileBadge, FileBarChart, Package, CalendarCheck, CalendarDays, ClipboardList, GraduationCap, IdCard, IndianRupee, KeyRound, LayoutDashboard, ListOrdered, Megaphone, Menu, Globe, MessageSquareText, Settings, ShieldCheck, UserRoundCog, Users, Wallet, type LucideIcon, Library } from "lucide-react";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet";
import { cn } from "@/lib/utils";
import { activeNavHref, groupNavItems, type NavIcon, type NavItem } from "./nav-items";

const ICONS: Record<NavIcon, LucideIcon> = {
  dashboard: LayoutDashboard,
  admissions: ClipboardList,
  students: IdCard,
  rollNumbers: ListOrdered,
  academic: GraduationCap,
  users: Users,
  roles: ShieldCheck,
  settings: Settings,
  account: KeyRound,
  staff: UserRoundCog,
  leave: CalendarDays,
  staffAttendance: CalendarCheck,
  payroll: Wallet,
  fees: IndianRupee,
  notices: Megaphone,
  transport: Bus,
  library: Library,
  certificates: Award,
  inventory: Package,
  schooldocs: FileBadge,
  events: CalendarCheck,
  website: Globe,
  enquiries: MessageSquareText,
  assistant: Bot,
  reports: FileBarChart,
};

/** Desktop sidebar (≥ lg): grouped, stays in view and scrolls on its own when the screen is short. */
export function SidebarNav({ items, schoolName }: { items: NavItem[]; schoolName: string }) {
  const current = activeNavHref(usePathname(), items);
  return (
    <div className="sticky top-0 flex h-dvh flex-col">
      <div className="flex items-center gap-3 border-b px-5 py-4">
        <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-erp-mark text-slate-900">
          <GraduationCap className="size-5" aria-hidden="true" />
        </span>
        <p className="min-w-0 leading-tight">
          <span className="line-clamp-2 text-sm font-semibold">{schoolName}</span>
          <span className="text-xs text-muted-foreground">Staff area</span>
        </p>
      </div>
      <nav aria-label="Main" className="min-h-0 flex-1 overflow-y-auto px-3 pt-3 pb-6">
        {groupNavItems(items).map((group) => (
          <div key={group.label ?? "top"} className="mb-4">
            {group.label && <p className="mb-1 px-3 text-xs font-medium text-muted-foreground">{group.label}</p>}
            <ul className="grid gap-0.5">
              {group.items.map((item) => {
                const Icon = ICONS[item.icon];
                const active = item.href === current;
                return (
                  <li key={item.href}>
                    <Link
                      href={item.href}
                      aria-current={active ? "page" : undefined}
                      className={cn(
                        "relative flex min-h-11 items-center gap-3 rounded-lg px-3 text-sm outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring pointer-fine:min-h-9",
                        active && "bg-muted font-semibold before:absolute before:inset-y-2 before:left-0 before:w-1 before:rounded-full before:bg-erp-mark",
                      )}
                    >
                      <Icon className={cn("size-4 shrink-0 text-muted-foreground", active && "text-erp-mark")} aria-hidden="true" />
                      {item.label}
                    </Link>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </nav>
    </div>
  );
}

/** Where the user is, in the top bar of large screens ("Students"). The page's own <h1> follows below. */
export function CurrentSection({ items }: { items: NavItem[] }) {
  const current = activeNavHref(usePathname(), items);
  return <>{items.find((i) => i.href === current)?.label ?? "Staff area"}</>;
}

/** On a phone the open tab can sit outside the visible part of a tab bar: bring it into view after each navigation. */
export function RevealActiveTab() {
  const pathname = usePathname();
  useEffect(() => {
    for (const tab of document.querySelectorAll<HTMLElement>('#main nav.overflow-x-auto [aria-current="page"]')) {
      const bar = tab.closest("nav");
      if (bar) bar.scrollLeft += tab.getBoundingClientRect().left - bar.getBoundingClientRect().left - (bar.clientWidth - tab.offsetWidth) / 2;
    }
  }, [pathname]);
  return null;
}

/** Mobile bottom tab bar (< lg): up to 4 shortcuts; with more items, 3 shortcuts + "More" (sheet). 60px touch targets. */
export function BottomNav({ items }: { items: NavItem[] }) {
  const current = activeNavHref(usePathname(), items);
  const [open, setOpen] = useState(false);
  const overflow = items.length > 4;
  const primary = overflow ? items.slice(0, 3) : items;
  const rest = overflow ? items.slice(3) : [];
  const restActive = rest.some((i) => i.href === current);
  const tab = "group flex min-h-15 w-full flex-col items-center justify-center gap-0.5 px-1 text-center text-xs text-muted-foreground outline-none";
  const pill = "grid h-7 w-14 place-items-center rounded-full group-focus-visible:ring-2 group-focus-visible:ring-ring";
  return (
    <nav aria-label="Main" className="fixed inset-x-0 bottom-0 z-20 border-t bg-background pb-[env(safe-area-inset-bottom)] lg:hidden">
      <ul className="mx-auto flex max-w-xl">
        {primary.map((item) => {
          const Icon = ICONS[item.icon];
          const active = item.href === current;
          return (
            <li key={item.href} className="min-w-0 flex-1">
              <Link href={item.href} aria-current={active ? "page" : undefined} className={cn(tab, active && "font-semibold text-primary")}>
                <span className={cn(pill, active && "bg-accent")}>
                  <Icon className="size-5" aria-hidden="true" />
                </span>
                {item.label}
              </Link>
            </li>
          );
        })}
        {overflow && (
          <li className="min-w-0 flex-1">
            <Sheet open={open} onOpenChange={setOpen}>
              <SheetTrigger className={cn(tab, restActive && "font-semibold text-primary")}>
                <span className={cn(pill, restActive && "bg-accent")}>
                  <Menu className="size-5" aria-hidden="true" />
                </span>
                More
              </SheetTrigger>
              <SheetContent side="bottom" className="max-h-[85dvh] gap-0 rounded-t-2xl pb-[env(safe-area-inset-bottom)]">
                <SheetHeader className="border-b">
                  <SheetTitle>More</SheetTitle>
                  <SheetDescription className="sr-only">Other sections</SheetDescription>
                </SheetHeader>
                <div className="grid min-h-0 gap-5 overflow-y-auto overscroll-contain px-4 pt-4 pb-6">
                  {groupNavItems(rest).map((group) => (
                    <section key={group.label ?? "top"}>
                      {group.label && <h3 className="mb-2 text-xs font-medium text-muted-foreground">{group.label}</h3>}
                      <ul className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                        {group.items.map((item) => {
                          const Icon = ICONS[item.icon];
                          const active = item.href === current;
                          return (
                            <li key={item.href}>
                              <Link
                                href={item.href}
                                onClick={() => setOpen(false)}
                                aria-current={active ? "page" : undefined}
                                className={cn("flex h-full min-h-12 items-center gap-2.5 rounded-lg border px-3 py-2 text-sm leading-tight hover:bg-muted", active && "border-primary bg-accent font-semibold")}
                              >
                                <Icon className="size-5 shrink-0 text-primary" aria-hidden="true" />
                                {item.label}
                              </Link>
                            </li>
                          );
                        })}
                      </ul>
                    </section>
                  ))}
                </div>
              </SheetContent>
            </Sheet>
          </li>
        )}
      </ul>
    </nav>
  );
}
