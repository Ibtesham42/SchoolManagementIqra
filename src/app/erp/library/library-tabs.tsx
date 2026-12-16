import Link from "next/link";
import { requireAuth } from "@/lib/auth/context";
import { cn } from "@/lib/utils";
import { canManageLibrary, canUseDesk } from "@/modules/library/library.policy";

export type LibraryTab = "catalogue" | "desk" | "overdue" | "fines" | "reports" | "categories" | "import" | "rules";

/**
 * Section navigation for /erp/library (links, not ARIA tabs: each is its own page). Shown by permission: Desk, Overdue,
 * Fines and Reports need library.issue / library.manage (borrower names); Import needs library.manage. `manage` is
 * kept for the existing callers and ignored (the session decides).
 */
export async function LibraryTabs({ current }: { current: LibraryTab; manage?: boolean }) {
  const ctx = await requireAuth();
  const desk = canUseDesk(ctx);
  const manage = canManageLibrary(ctx);
  const tabs: { key: LibraryTab; href: string; label: string; show: boolean }[] = [
    { key: "desk", href: "/erp/library/desk", label: "Desk", show: desk },
    { key: "catalogue", href: "/erp/library", label: "Catalogue", show: true },
    { key: "overdue", href: "/erp/library/overdue", label: "Overdue", show: desk },
    { key: "fines", href: "/erp/library/fines", label: "Fines", show: desk },
    { key: "reports", href: "/erp/library/reports", label: "Reports", show: true },
    { key: "categories", href: "/erp/library/categories", label: "Categories", show: true },
    { key: "import", href: "/erp/library/import", label: "Import", show: manage },
    { key: "rules", href: "/erp/library/rules", label: "Rules", show: true },
  ];
  return (
    <nav aria-label="Library sections" className="-mx-1 overflow-x-auto">
      <ul className="flex gap-1 px-1">
        {tabs
          .filter((t) => t.show)
          .map((t) => (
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
