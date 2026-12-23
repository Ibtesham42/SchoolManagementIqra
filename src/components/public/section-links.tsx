import { SiteLink } from "./site-link";

/** Links between the pages of one menu group ("About us", "Principal's message", …), under the page title. */
export function SectionLinks({ links, path }: { links: { label: string; href: string }[]; path: string }) {
  if (links.length < 2) return null;
  return (
    <nav aria-label="In this section" className="border-b">
      <ul className="mx-auto flex max-w-6xl flex-wrap gap-x-6 px-4">
        {links.map((l) => (
          <li key={l.href}>
            <SiteLink href={l.href} current={l.href === path ? "page" : undefined} className="inline-flex min-h-11 items-center border-b-3 border-transparent text-[0.95rem] text-muted-foreground hover:text-primary focus-visible:ring-3 focus-visible:ring-ring focus-visible:outline-none aria-[current]:border-site-accent aria-[current]:font-semibold aria-[current]:text-primary">
              {l.label}
            </SiteLink>
          </li>
        ))}
      </ul>
    </nav>
  );
}
