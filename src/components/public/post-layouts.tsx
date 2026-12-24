import Link from "next/link";
import { MapPin } from "lucide-react";
import { DateBlock } from "./date-block";
import type { PostListItem } from "./post-list";
import { SiteImage } from "./site-image";

const TITLE = "rounded-sm text-primary underline-offset-4 hover:underline focus-visible:ring-3 focus-visible:ring-ring focus-visible:outline-none";

/** Notices as they are read in the office: important ones on top, then month by month, newest first. */
export function NoticeRegister({ items }: { items: PostListItem[] }) {
  const pinned = items.filter((n) => n.pinned);
  const months = new Map<string, PostListItem[]>();
  for (const n of items) {
    if (n.pinned) continue;
    const k = n.parts ? `${n.parts.month} ${n.parts.year}` : "";
    months.set(k, [...(months.get(k) ?? []), n]);
  }
  return (
    <div className="grid grid-cols-1 gap-10">
      {pinned.length > 0 && (
        <section aria-labelledby="important" className="bg-[#fff4d6] px-4 py-5 sm:px-6">
          <h2 id="important" className="text-xl font-bold">
            Important
          </h2>
          <ul className="divide-y divide-[#e3cf94]">{pinned.map((n) => <Notice key={n.href} n={n} />)}</ul>
        </section>
      )}
      {[...months].map(([month, rows]) => (
        <section key={month} aria-label={month || "Notices"} className="grid grid-cols-1 gap-x-10 md:grid-cols-[9rem_minmax(0,1fr)]">
          <h2 className="border-b-2 border-foreground pb-1 text-xl font-bold md:border-b-0 md:pt-4">{month}</h2>
          <ul className="divide-y md:border-t-2 md:border-foreground">{rows.map((n) => <Notice key={n.href} n={n} />)}</ul>
        </section>
      ))}
    </div>
  );
}

function Notice({ n }: { n: PostListItem }) {
  return (
    <li className="py-4">
      <h3 className="text-xl leading-snug font-semibold break-words">
        <Link href={n.href} className={`inline-block max-w-full py-2 ${TITLE}`}>
          {n.title}
        </Link>
      </h3>
      {n.summary && <p className="max-w-prose break-words">{n.summary}</p>}
      <p className="mt-1 text-sm text-muted-foreground">
        <time dateTime={n.dateTime}>{n.dateLabel}</time>
      </p>
    </li>
  );
}

/** News: the newest story large, the rest in two columns. A story without a photo is simply text. */
export function NewsPage({ items }: { items: PostListItem[] }) {
  const [lead, ...rest] = items;
  if (!lead) return null;
  return (
    <div className="grid grid-cols-1 gap-10">
      <article className={lead.imageSrc ? "grid grid-cols-1 items-center gap-5 md:grid-cols-[3fr_2fr] md:gap-10" : "max-w-3xl"}>
        {lead.imageSrc && <SiteImage src={lead.imageSrc} alt="" priority sizes="(min-width: 768px) 42rem, 100vw" className="aspect-[3/2] w-full object-cover" />}
        <Story n={lead} large />
      </article>
      {rest.length > 0 && (
        <ul className="grid grid-cols-1 gap-x-10 gap-y-8 border-t pt-8 sm:grid-cols-2">
          {rest.map((n) => (
            <li key={n.href} className="grid grid-cols-1 content-start gap-3">
              {n.imageSrc && <SiteImage src={n.imageSrc} alt="" sizes="(min-width: 640px) 34rem, 100vw" className="aspect-[3/2] w-full object-cover" />}
              <Story n={n} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Story({ n, large }: { n: PostListItem; large?: boolean }) {
  return (
    <div className="min-w-0">
      <p className="text-sm text-muted-foreground">
        <time dateTime={n.dateTime}>{n.dateLabel}</time>
      </p>
      <h2 className={`leading-tight font-bold break-words ${large ? "text-3xl md:text-4xl" : "text-2xl"}`}>
        <Link href={n.href} className={`inline-block max-w-full py-2 ${TITLE}`}>
          {n.title}
        </Link>
      </h2>
      {n.summary && <p className={`break-words ${large ? "text-lg" : ""}`}>{n.summary}</p>}
    </div>
  );
}

/** Events with a calendar leaf; events that are over are greyed. */
export function EventList({ items, past }: { items: PostListItem[]; past?: boolean }) {
  return (
    <ul className="divide-y border-y">
      {items.map((e) => (
        <li key={e.href} className="flex items-start gap-4 py-5 sm:gap-6">
          {e.parts && <DateBlock parts={e.parts} faded={past} />}
          <div className="min-w-0 flex-1">
            <h3 className="text-xl leading-snug font-semibold break-words">
              <Link href={e.href} className={`inline-block -mt-2 max-w-full py-2.5 ${TITLE}`}>
                {e.title}
              </Link>
            </h3>
            <p className="text-muted-foreground">
              <time dateTime={e.dateTime}>{e.dateLabel}</time>
            </p>
            {e.location && (
              <p className="flex items-start gap-1.5 text-muted-foreground">
                <MapPin aria-hidden="true" className="mt-1 size-4 shrink-0" />
                <span className="min-w-0 break-words">{e.location}</span>
              </p>
            )}
            {e.summary && <p className="mt-1.5 max-w-prose break-words">{e.summary}</p>}
          </div>
          {e.imageSrc && <SiteImage src={e.imageSrc} alt="" sizes="13rem" className="hidden aspect-[4/3] w-52 shrink-0 object-cover md:block" />}
        </li>
      ))}
    </ul>
  );
}
