import Link from "next/link";
import { CalendarDays, MapPin } from "lucide-react";

export type PostListItem = {
  href: string;
  title: string;
  summary: string | null;
  dateLabel: string;
  dateTime: string;
  pinned: boolean;
  imageSrc: string | null;
  location: string | null;
};

/**
 * Phase 8C-M2 — the full list of published notices / news / events. One column on phones, cards from tablet width.
 * A cover image is decorative here (alt ""): the title next to it is the link text.
 */
export function PostList({ items, emptyText }: { items: PostListItem[]; emptyText: string }) {
  if (items.length === 0) return <p className="text-muted-foreground">{emptyText}</p>;
  return (
    <ul className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
      {items.map((p) => (
        <li key={p.href} className="flex flex-col overflow-hidden rounded-xl border bg-card">
          {p.imageSrc && (
            // eslint-disable-next-line @next/next/no-img-element -- PUBLIC cms image through the gated file route
            <img src={p.imageSrc} alt="" className="aspect-[16/9] w-full object-cover" loading="lazy" />
          )}
          <div className="grid gap-2 p-5">
            <p className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
              <CalendarDays aria-hidden="true" className="size-4" />
              <time dateTime={p.dateTime}>{p.dateLabel}</time>
              {p.pinned && <span className="rounded bg-primary/10 px-1.5 py-0.5 text-xs font-medium text-primary">Pinned</span>}
            </p>
            <h2 className="text-lg font-semibold break-words">
              <Link href={p.href} className="underline-offset-4 hover:underline focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none">
                {p.title}
              </Link>
            </h2>
            {p.location && (
              <p className="flex items-center gap-2 text-sm text-muted-foreground">
                <MapPin aria-hidden="true" className="size-4 shrink-0" />
                <span className="break-words">{p.location}</span>
              </p>
            )}
            {p.summary && <p className="text-sm text-muted-foreground break-words">{p.summary}</p>}
          </div>
        </li>
      ))}
    </ul>
  );
}
