import Link from "next/link";
import { cn } from "@/lib/utils";

export type TransportTab = "overview" | "vehicles" | "crew" | "settings";

/** Section navigation for /erp/transport (links, not ARIA tabs: each is its own page). */
/** `manage` = may edit transport settings (shows the Settings tab). */
export function TransportTabs({ current, manage }: { current: TransportTab; manage: boolean }) {
  const tabs: { key: TransportTab; href: string; label: string }[] = [
    { key: "overview", href: "/erp/transport", label: "Overview" },
    { key: "vehicles", href: "/erp/transport/vehicles", label: "Vehicles" },
    { key: "crew", href: "/erp/transport/crew", label: "Crew" },
    ...(manage ? [{ key: "settings" as const, href: "/erp/transport/settings", label: "Settings" }] : []),
  ];
  return (
    <nav aria-label="Transport sections" className="-mx-1 overflow-x-auto">
      <ul className="flex gap-1 px-1">
        {tabs.map((t) => (
          <li key={t.key}>
            <Link
              href={t.href}
              aria-current={t.key === current ? "page" : undefined}
              className={cn("inline-flex min-h-11 items-center rounded-lg px-3 text-sm whitespace-nowrap hover:bg-muted", t.key === current ? "bg-muted font-semibold" : "text-muted-foreground")}
            >
              {t.label}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}
