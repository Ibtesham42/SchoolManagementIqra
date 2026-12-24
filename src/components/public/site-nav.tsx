"use client";

import { usePathname } from "next/navigation";
import { useEffect, useRef, type ReactNode } from "react";
import { ChevronDown, LogIn, Menu, X } from "lucide-react";
import { LinkPending } from "./link-pending";
import { SearchForm } from "./search-form";
import { SiteLink } from "./site-link";

export type SiteMenuItem = { label: string; href: string; openInNewTab: boolean; children: { label: string; href: string; openInNewTab: boolean }[] };

export const PORTAL_LOGIN = "Parent & student login";
const FOCUS = "focus-visible:ring-3 focus-visible:ring-ring focus-visible:outline-none";

/** Pure: is `href` the page being shown, or the area it belongs to? External links never are. */
export function isCurrent(href: string, path: string): boolean {
  if (!href.startsWith("/") || href.startsWith("//")) return false;
  const h = href.split(/[?#]/)[0]!;
  return h === "/" ? path === "/" : path === h || path.startsWith(`${h}/`);
}

function NavLink({ item, path, className }: { item: { label: string; href: string; openInNewTab: boolean }; path: string; className: string }) {
  return (
    <SiteLink href={item.href} newTab={item.openInNewTab} current={item.href === path ? "page" : isCurrent(item.href, path) ? "true" : undefined} className={className}>
      {item.label}
      {item.href.startsWith("/") && <LinkPending />}
    </SiteLink>
  );
}

/**
 * The menus are <details>, so they open without JavaScript. This adds what <details> lacks: a menu closes after a link in
 * it is followed (the header stays mounted between pages), on Escape (focus returns to its button) and on a click outside.
 */
function MenuBehaviour({ children, className }: { children: ReactNode; className: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const open = () => [...(ref.current?.querySelectorAll<HTMLDetailsElement>("details[open]") ?? [])];
    const onClick = (e: MouseEvent) => {
      const t = e.target as Element;
      for (const d of open()) if (!d.contains(t) || t.closest("a")) d.open = false;
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      for (const d of open()) {
        if (d.contains(document.activeElement)) d.querySelector("summary")?.focus();
        d.open = false;
      }
    };
    document.addEventListener("click", onClick);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("click", onClick);
      document.removeEventListener("keydown", onKey);
    };
  }, []);
  return (
    <div ref={ref} className={className}>
      {children}
    </div>
  );
}

/** Below lg: one "Menu" button; sub-pages are listed under their parent, so nothing needs a second tap to be found. */
export function PhoneMenu({ menu }: { menu: SiteMenuItem[] }) {
  const path = usePathname() ?? "";
  const link = `flex min-h-11 items-center rounded-md px-3 hover:bg-muted aria-[current]:font-semibold aria-[current]:text-primary aria-[current]:bg-accent ${FOCUS}`;
  return (
    <MenuBehaviour className="lg:hidden">
      <details data-menu="phone" className="group">
        <summary className={`inline-flex min-h-11 cursor-pointer list-none items-center gap-2 rounded-md border border-input px-3 text-sm font-medium hover:bg-muted [&::-webkit-details-marker]:hidden ${FOCUS}`}>
          <Menu aria-hidden="true" className="size-5 group-open:hidden" />
          <X aria-hidden="true" className="hidden size-5 group-open:block" />
          Menu
        </summary>
        <nav aria-label="Main" className="absolute inset-x-0 top-full z-30 max-h-[calc(100dvh-5rem)] overflow-y-auto border-y bg-background px-4 py-3 shadow-lg">
          <div className="mx-auto max-w-6xl pt-1 pb-3">
            <SearchForm id="menu-search" />
          </div>
          <ul className="mx-auto grid max-w-6xl gap-x-6 sm:grid-cols-2">
            {menu.map((m) => (
              <li key={`${m.label}-${m.href}`}>
                <NavLink item={m} path={path} className={link} />
                {m.children.length > 0 && (
                  <ul className="mb-1 ml-3 border-l pl-2">
                    {m.children.map((c) => (
                      <li key={`${c.label}-${c.href}`}>
                        <NavLink item={c} path={path} className={`${link} text-sm`} />
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            ))}
            <li className="mt-2 border-t pt-2 sm:col-span-2">
              <SiteLink href="/login" className={`${link} gap-2`}>
                <LogIn aria-hidden="true" className="size-4" /> {PORTAL_LOGIN}
              </SiteLink>
            </li>
          </ul>
        </nav>
      </details>
    </MenuBehaviour>
  );
}

/** From lg: a row with every top-level page; the current one is underlined. */
export function DesktopMenu({ menu }: { menu: SiteMenuItem[] }) {
  const path = usePathname() ?? "";
  const top = `inline-flex min-h-12 items-center gap-1 border-b-3 px-3 text-[1.02rem] font-semibold hover:text-primary focus-visible:ring-inset ${FOCUS}`;
  return (
    <MenuBehaviour className="hidden lg:block">
      <nav aria-label="Main" className="mx-auto max-w-6xl px-4">
        <ul className="-ml-3 flex flex-wrap">
          {menu.map((m, i) => (
            <li key={`${m.label}-${m.href}`}>
              {m.children.length === 0 ? (
                <NavLink item={m} path={path} className={`${top} border-transparent aria-[current]:border-site-accent aria-[current]:text-primary`} />
              ) : (
                <details name="site-menu" className="group relative">
                  <summary className={`${top} cursor-pointer list-none [&::-webkit-details-marker]:hidden ${[m, ...m.children].some((x) => isCurrent(x.href, path)) ? "border-site-accent text-primary" : "border-transparent"}`}>
                    {m.label}
                    <ChevronDown aria-hidden="true" className="size-4 transition-transform group-open:rotate-180" />
                  </summary>
                  <ul className={`absolute top-full z-30 min-w-56 border bg-background py-1 text-foreground shadow-lg ${i >= menu.length / 2 ? "right-0" : "left-0"}`}>
                    {[m, ...m.children].map((c) => (
                      <li key={`${c.label}-${c.href}`}>
                        <NavLink item={c} path={path} className={`flex min-h-11 items-center px-4 text-sm hover:bg-muted aria-[current]:font-semibold aria-[current]:text-primary focus-visible:ring-inset ${FOCUS}`} />
                      </li>
                    ))}
                  </ul>
                </details>
              )}
            </li>
          ))}
        </ul>
      </nav>
    </MenuBehaviour>
  );
}
