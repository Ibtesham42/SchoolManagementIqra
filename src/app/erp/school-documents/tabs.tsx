import Link from "next/link";
import { cn } from "@/lib/utils";

export function SchoolDocTabs({ current }: { current: "register" | "expiring" }) {
  const tabs = [
    { key: "register", href: "/erp/school-documents", label: "Register" },
    { key: "expiring", href: "/erp/school-documents/expiring", label: "Expiring" },
  ] as const;
  return (
    <nav aria-label="School documents sections">
      <ul className="flex gap-1">
        {tabs.map((t) => (
          <li key={t.key}>
            <Link href={t.href} aria-current={t.key === current ? "page" : undefined} className={cn("inline-flex min-h-11 items-center rounded-lg px-3 text-sm hover:bg-muted", t.key === current ? "bg-muted font-semibold" : "text-muted-foreground")}>
              {t.label}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}
