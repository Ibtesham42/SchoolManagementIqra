import Link from "next/link";
import type { ReactNode } from "react";

/**
 * Phase 8C-M1 — a CMS link (menus, buttons). Hrefs were validated when saved (internal path, https:, mailto:, tel:);
 * internal paths use client navigation, anything else is a plain anchor. "Open in a new tab" adds noopener / noreferrer.
 * `current`: this link is the page being shown ("page") or the area that page belongs to ("true").
 */
export function SiteLink({ href, newTab, current, className, children }: { href: string; newTab?: boolean; current?: "page" | "true"; className?: string; children: ReactNode }) {
  const extra = { ...(newTab ? { target: "_blank", rel: "noopener noreferrer" } : {}), ...(current ? { "aria-current": current } : {}) };
  if (href.startsWith("/") && !href.startsWith("//")) {
    return (
      <Link href={href} className={className} {...extra}>
        {children}
      </Link>
    );
  }
  return (
    <a href={href} className={className} {...extra}>
      {children}
    </a>
  );
}
