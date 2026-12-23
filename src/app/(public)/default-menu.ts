import type { SiteMenuItem } from "@/components/public/site-header";

const link = (label: string, href: string) => ({ label, href, openInNewTab: false });
const item = (label: string, href: string, children: SiteMenuItem["children"] = []): SiteMenuItem => ({ ...link(label, href), children });

/**
 * Navigation shown until the school saves its own menu in the CMS (Website → Menus), which then replaces it entirely.
 * It only names pages that exist as routes; it states no school facts.
 */
export const DEFAULT_HEADER_MENU: SiteMenuItem[] = [
  item("Home", "/"),
  item("About us", "/about", [
    link("Principal's message", "/principal-message"),
    link("History and vision", "/history-vision"),
    link("Facilities", "/facilities"),
    link("Our staff", "/staff"),
  ]),
  item("Academics", "/academics"),
  item("Admissions", "/admissions"),
  item("Notices", "/notices", [link("News", "/news")]),
  item("Events", "/events"),
  item("Gallery", "/gallery"),
  item("Downloads", "/downloads"),
  item("Contact", "/contact"),
];

export const DEFAULT_FOOTER_MENU: SiteMenuItem[] = [
  item("About us", "/about"),
  item("Admissions", "/admissions"),
  item("Notices", "/notices"),
  item("Events", "/events"),
  item("Downloads", "/downloads"),
  item("Contact", "/contact"),
];

/** Pure: the menu group `path` belongs to (its parent and siblings), or nothing when it stands alone. */
export function sectionLinks(menu: SiteMenuItem[], path: string): { label: string; href: string }[] {
  const group = menu.find((m) => m.children.length > 0 && [m, ...m.children].some((l) => l.href === path));
  return group ? [group, ...group.children].filter((l) => l.href.startsWith("/")).map(({ label, href }) => ({ label, href })) : [];
}

/** The school's own menu, or the default one while it has none. */
export const menuOrDefault = (saved: SiteMenuItem[], fallback: SiteMenuItem[]): SiteMenuItem[] => (saved.length > 0 ? saved : fallback);
