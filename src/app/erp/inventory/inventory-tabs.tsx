import Link from "next/link";
import { cn } from "@/lib/utils";

export type InventoryTab = "stock" | "low" | "assets" | "maintenance" | "disposals" | "setup" | "import";

/** Section links for /erp/inventory (each is its own page). `manage` adds the Import tab (Phase 7F-M3). */
export function InventoryTabs({ current, manage = false }: { current: InventoryTab; manage?: boolean }) {
  const tabs: { key: InventoryTab; href: string; label: string }[] = [
    { key: "stock", href: "/erp/inventory", label: "Stock" },
    { key: "low", href: "/erp/inventory/low-stock", label: "Low stock" },
    { key: "assets", href: "/erp/inventory/assets", label: "Assets" },
    { key: "maintenance", href: "/erp/inventory/maintenance", label: "Maintenance" },
    { key: "disposals", href: "/erp/inventory/disposals", label: "Disposals" },
    { key: "setup", href: "/erp/inventory/setup", label: "Setup" },
    ...(manage ? [{ key: "import" as const, href: "/erp/inventory/import", label: "Import" }] : []),
  ];
  return (
    <nav aria-label="Inventory sections" className="-mx-1 overflow-x-auto">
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
