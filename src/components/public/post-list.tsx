import Link from "next/link";
import { MapPin } from "lucide-react";
import type { DateParts } from "./date-block";
import { SiteImage } from "./site-image";

export type PostListItem = {
  href: string;
  title: string;
  summary: string | null;
  dateLabel: string;
  dateTime: string;
  /** The date in pieces, for the calendar leaf and the month headings. */
  parts?: DateParts;
  pinned: boolean;
  imageSrc?: string | null;
  location?: string | null;
};

/**
 * Phase 8C-M2 — published notices / news / events as a ruled list: date, then title and summary, then the cover if there is
 * one. The same list serves the listing pages and the home page. A cover is decorative here (alt ""): the title next to it
 * is the link text.
 */
export function PostList({ items, emptyText }: { items: PostListItem[]; emptyText: string }) {
  if (items.length === 0) return <p className="text-muted-foreground">{emptyText}</p>;
  return (
    <ul className="divide-y border-y">
      {items.map((p) => (
        <li key={p.href} className="flex items-start gap-4 py-4">
          <div className="min-w-0 flex-1 md:grid md:grid-cols-[9.5rem_minmax(0,1fr)] md:gap-6">
            <p className="text-sm text-muted-foreground md:pt-3 md:pointer-fine:pt-1.5">
              <time dateTime={p.dateTime}>{p.dateLabel}</time>
              {p.pinned && <span className="ml-2 inline-block rounded-sm bg-primary px-1.5 py-0.5 text-xs font-medium text-primary-foreground md:mt-1 md:ml-0 md:block md:w-fit">Pinned</span>}
            </p>
            <div className="min-w-0">
              <h3 className="text-lg leading-snug font-semibold break-words">
                <Link href={p.href} className="inline-block max-w-full rounded-sm py-2.5 text-primary underline-offset-4 hover:underline focus-visible:ring-3 focus-visible:ring-ring focus-visible:outline-none md:pointer-fine:py-1">
                  {p.title}
                </Link>
              </h3>
              {p.location && (
                <p className="flex items-center gap-1.5 text-sm text-muted-foreground">
                  <MapPin aria-hidden="true" className="size-4 shrink-0" />
                  <span className="min-w-0 break-words">{p.location}</span>
                </p>
              )}
              {p.summary && <p className="mt-1 max-w-prose break-words text-muted-foreground">{p.summary}</p>}
            </div>
          </div>
          {p.imageSrc && (
            <SiteImage src={p.imageSrc} alt="" sizes="10rem" className="aspect-[4/3] w-24 shrink-0 object-cover sm:w-40" />
          )}
        </li>
      ))}
    </ul>
  );
}
