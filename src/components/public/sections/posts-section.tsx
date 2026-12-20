import Link from "next/link";
import { SectionShell } from "./section-shell";

export type PostCard = { href: string; title: string; summary: string | null; dateLabel: string; dateTime: string; pinned: boolean };

/** Latest notices / news / events. Empty → a short line (never invented items). */
export function PostsSection({ heading, label, posts, moreHref, emptyText }: { heading?: string; label: string; posts: PostCard[]; moreHref: string; emptyText: string }) {
  return (
    <SectionShell heading={heading} label={label}>
      {posts.length === 0 ? (
        <p className="text-muted-foreground">{emptyText}</p>
      ) : (
        <ul className="grid gap-3 md:grid-cols-2 lg:grid-cols-3">
          {posts.map((p) => (
            <li key={p.href} className="rounded-xl border bg-card p-5">
              <p className="text-sm text-muted-foreground">
                <time dateTime={p.dateTime}>{p.dateLabel}</time>
                {p.pinned && <span className="ml-2 rounded bg-primary/10 px-1.5 py-0.5 text-xs font-medium text-primary">Pinned</span>}
              </p>
              <h3 className="mt-1 font-semibold">
                <Link href={p.href} className="underline-offset-4 hover:underline">
                  {p.title}
                </Link>
              </h3>
              {p.summary && <p className="mt-2 text-sm text-muted-foreground">{p.summary}</p>}
            </li>
          ))}
        </ul>
      )}
      <p>
        <Link href={moreHref} className="inline-flex min-h-11 items-center font-medium text-primary underline-offset-4 hover:underline">
          See all {label.toLowerCase()}
        </Link>
      </p>
    </SectionShell>
  );
}
