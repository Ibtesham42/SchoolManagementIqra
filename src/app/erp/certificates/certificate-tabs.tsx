import Link from "next/link";
import { cn } from "@/lib/utils";

export type CertificateTab = "register" | "new" | "numbering";

/** Section links for /erp/certificates (each is its own page). */
export function CertificateTabs({ current }: { current: CertificateTab }) {
  const tabs: { key: CertificateTab; href: string; label: string }[] = [
    { key: "register", href: "/erp/certificates", label: "Register" },
    { key: "new", href: "/erp/certificates/new", label: "Prepare" },
    { key: "numbering", href: "/erp/certificates/numbering", label: "Numbering" },
  ];
  return (
    <nav aria-label="Certificate sections" className="-mx-1 overflow-x-auto">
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
