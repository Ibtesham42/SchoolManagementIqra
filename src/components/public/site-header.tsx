import Link from "next/link";
import { LogIn, Search } from "lucide-react";
import { DesktopMenu, PhoneMenu, PORTAL_LOGIN, type SiteMenuItem } from "./site-nav";

export type { SiteMenuItem };

const FOCUS = "focus-visible:ring-3 focus-visible:ring-ring focus-visible:outline-none";

/**
 * Phase 8C-M1 — public header: logo and school name, family sign-in (staff sign in from the footer, /admin/login) and the
 * CMS header menu (two levels). The menus work without JavaScript (site-nav).
 */
export function SiteHeader({ schoolName, logoSrc, menu }: { schoolName: string; logoSrc: string | null; menu: SiteMenuItem[] }) {
  return (
    <header className="relative z-20 border-b bg-background">
      <a href="#main" className="sr-only focus:not-sr-only focus:absolute focus:top-2 focus:left-2 focus:z-50 focus:rounded-md focus:bg-background focus:px-4 focus:py-3 focus:shadow">
        Skip to content
      </a>
      <div className="mx-auto flex max-w-6xl items-center justify-between gap-3 px-4 py-2.5 lg:pt-4 lg:pb-2">
        <Link href="/" className={`inline-flex min-h-11 min-w-0 items-center gap-3 rounded-md ${FOCUS}`}>
          {logoSrc && (
            // eslint-disable-next-line @next/next/no-img-element -- PUBLIC logo through the file route
            <img src={logoSrc} alt="" width={56} height={56} className="size-10 shrink-0 object-contain lg:size-14" />
          )}
          <span className="line-clamp-2 font-display text-xl leading-tight font-bold break-words text-primary lg:text-3xl">{schoolName}</span>
        </Link>
        <div className="flex shrink-0 items-center gap-2">
          <Link href="/search" className={`hidden min-h-11 items-center gap-2 rounded-md px-3 text-sm font-semibold text-primary hover:bg-muted lg:inline-flex ${FOCUS}`}>
            <Search aria-hidden="true" className="size-4" /> Search
          </Link>
          <Link href="/login" className={`inline-flex min-h-11 min-w-11 items-center justify-center gap-2 rounded-md text-sm font-semibold text-primary hover:bg-muted sm:px-3 lg:border lg:border-input ${FOCUS}`}>
            <LogIn aria-hidden="true" className="size-5 sm:size-4" /> <span className="sr-only sm:not-sr-only">{PORTAL_LOGIN}</span>
          </Link>
          {menu.length > 0 && <PhoneMenu menu={menu} />}
        </div>
      </div>
      {menu.length > 0 && <DesktopMenu menu={menu} />}
    </header>
  );
}
