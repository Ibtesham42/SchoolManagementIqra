import Link from "next/link";
import { ChevronDown, LogIn, Menu } from "lucide-react";
import { SiteLink } from "./site-link";

export type SiteMenuItem = { label: string; href: string; openInNewTab: boolean; children: { label: string; href: string; openInNewTab: boolean }[] };

const LINK = "inline-flex min-h-11 items-center rounded-md px-3 text-sm font-medium hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none";

/**
 * Phase 8C-M1 — public header: school name (and logo), the CMS header menu (two levels), sign-in. No JavaScript: on
 * phones the menu is a <details> disclosure; on wider screens the links sit in a row and sub-menus are <details> too.
 */
export function SiteHeader({ schoolName, logoSrc, menu }: { schoolName: string; logoSrc: string | null; menu: SiteMenuItem[] }) {
  const items = menu.map((m) => (
    <li key={`${m.label}-${m.href}`}>
      {m.children.length === 0 ? (
        <SiteLink href={m.href} newTab={m.openInNewTab} className={LINK}>
          {m.label}
        </SiteLink>
      ) : (
        <details className="group relative">
          <summary className={`${LINK} cursor-pointer list-none gap-1 [&::-webkit-details-marker]:hidden`}>
            {m.label}
            <ChevronDown aria-hidden="true" className="size-4 transition-transform group-open:rotate-180" />
          </summary>
          <ul className="grid gap-1 py-1 pl-3 md:absolute md:left-0 md:z-20 md:min-w-48 md:rounded-md md:border md:bg-background md:p-1 md:shadow-md">
            <li>
              <SiteLink href={m.href} newTab={m.openInNewTab} className={`${LINK} w-full`}>
                {m.label}
              </SiteLink>
            </li>
            {m.children.map((c) => (
              <li key={`${c.label}-${c.href}`}>
                <SiteLink href={c.href} newTab={c.openInNewTab} className={`${LINK} w-full`}>
                  {c.label}
                </SiteLink>
              </li>
            ))}
          </ul>
        </details>
      )}
    </li>
  ));
  return (
    <header className="border-b bg-background">
      <a href="#main" className="sr-only focus:not-sr-only focus:absolute focus:top-2 focus:left-2 focus:z-50 focus:rounded-md focus:bg-background focus:px-3 focus:py-2 focus:shadow">
        Skip to content
      </a>
      <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-2 px-4 py-2">
        <Link href="/" className="inline-flex min-h-11 min-w-0 items-center gap-2 rounded-md font-semibold focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none">
          {logoSrc && (
            // eslint-disable-next-line @next/next/no-img-element -- PUBLIC logo through the file route
            <img src={logoSrc} alt="" width={40} height={40} className="size-10 shrink-0 object-contain" />
          )}
          <span className="truncate">{schoolName}</span>
        </Link>
        <div className="flex items-center gap-1">
          {items.length > 0 && (
            <details className="group md:hidden">
              <summary className={`${LINK} cursor-pointer list-none gap-2 [&::-webkit-details-marker]:hidden`}>
                <Menu aria-hidden="true" className="size-5" /> Menu
              </summary>
              <nav aria-label="Main" className="absolute inset-x-0 z-30 mt-2 border-b bg-background px-4 pb-3 shadow-md">
                <ul className="grid gap-1">{items}</ul>
              </nav>
            </details>
          )}
          <Link href="/login" className={`${LINK} gap-2`}>
            <LogIn aria-hidden="true" className="size-4" /> Sign in
          </Link>
        </div>
        {items.length > 0 && (
          <nav aria-label="Main" className="hidden w-full md:block">
            <ul className="flex flex-wrap gap-1">{items}</ul>
          </nav>
        )}
      </div>
    </header>
  );
}
