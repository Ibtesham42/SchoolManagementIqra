import Link from "next/link";
import { cn } from "@/lib/utils";

export type TransportTab = "overview" | "routes" | "allocations" | "reports" | "rollover" | "slabs" | "vehicles" | "crew" | "settings";

/** Section navigation for /erp/transport (links, not ARIA tabs: each is its own page). */
/** `manage` = may edit transport settings (shows the Settings tab); `rollover` = transport.manage (shows Rollover). */
export function TransportTabs({ current, manage, rollover = false }: { current: TransportTab; manage: boolean; rollover?: boolean }) {
  const tabs: { key: TransportTab; href: string; label: string }[] = [
    { key: "overview", href: "/erp/transport", label: "Overview" },
    { key: "routes", href: "/erp/transport/routes", label: "Routes" },
    { key: "allocations", href: "/erp/transport/allocations", label: "Students" },
    { key: "reports", href: "/erp/transport/reports", label: "Reports" },
    ...(rollover ? [{ key: "rollover" as const, href: "/erp/transport/rollover", label: "Next session" }] : []),
    { key: "slabs", href: "/erp/transport/slabs", label: "Fares" },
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

/** The session to show: ?session=, else the current one, else the newest. */
export function pickSession<T extends { id: string; isCurrent: boolean }>(sessions: T[], wanted: string | string[] | undefined): T | undefined {
  return sessions.find((s) => s.id === wanted) ?? sessions.find((s) => s.isCurrent) ?? sessions[0];
}

/** GET picker for the academic session (server-rendered). Hidden when there is one session or none. */
export function SessionPicker({ sessions, current, action }: { sessions: { id: string; name: string; status: string }[]; current: string; action: string }) {
  if (sessions.length <= 1) return null;
  return (
    <form method="get" action={action} className="grid gap-3 rounded-lg border p-3 sm:grid-cols-[1fr_auto] sm:items-end">
      <label className="grid gap-1.5 text-sm font-medium" htmlFor="transport-session">
        Academic session
        <select id="transport-session" name="session" defaultValue={current} className="h-11 w-full rounded-lg border border-input bg-background px-3 text-base sm:pointer-fine:h-9 sm:text-sm">
          {sessions.map((x) => (
            <option key={x.id} value={x.id}>
              {x.name} ({x.status.toLowerCase()})
            </option>
          ))}
        </select>
      </label>
      <button type="submit" className="min-h-11 rounded-lg border px-4 text-sm font-medium hover:bg-muted">
        Show
      </button>
    </form>
  );
}
