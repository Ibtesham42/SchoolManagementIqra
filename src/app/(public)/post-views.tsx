import Link from "next/link";
import { notFound } from "next/navigation";
import { CalendarDays, MapPin } from "lucide-react";
import { formatDate, formatDateTime } from "@/lib/format";
import { getPublishedPost, listPastEvents, listPublishedPosts, listUpcomingEvents, type PublicPostSummary } from "@/modules/cms/cms.public";
import { getSchoolProfilePublic } from "@/modules/settings/settings.public";
import { PageHeading } from "@/components/public/page-heading";
import { Pager } from "@/components/public/pager";
import { dateParts } from "@/components/public/date-block";
import { NextSteps } from "@/components/public/next-steps";
import { EventList, NewsPage, NoticeRegister } from "@/components/public/post-layouts";
import type { PostListItem } from "@/components/public/post-list";
import { RichText } from "@/components/public/rich-text";
import { SiteImage } from "@/components/public/site-image";
import { publicMetadata } from "./page-meta";
import { fileSrc, POST_AREA, POST_LABEL } from "./site-data";

type Kind = "NOTICE" | "NEWS" | "EVENT";

const EMPTY: Record<Kind, { lead: string; links: { href: string; label: string }[] }> = {
  NOTICE: { lead: "There are no notices at the moment. New ones are put up on this page.", links: [{ href: "/events", label: "Events" }, { href: "/downloads", label: "Forms and circulars" }] },
  NEWS: { lead: "No news has been published yet.", links: [{ href: "/notices", label: "Notices" }, { href: "/gallery", label: "Photos" }] },
  EVENT: { lead: "No events have been published yet.", links: [{ href: "/notices", label: "Notices" }, { href: "/news", label: "News" }] },
};
const BACK = "inline-flex min-h-11 items-center font-medium text-primary underline underline-offset-4";

/** Pure: a published post → a list card. Events are dated by their start, the rest by their publish date. */
export function toPostListItem(kind: Kind, p: PublicPostSummary, timeZone: string): PostListItem {
  const when = kind === "EVENT" && p.eventStartsAt ? p.eventStartsAt : p.publishAt;
  return {
    href: `${POST_AREA[kind]}/${encodeURIComponent(p.slug)}`,
    title: p.title,
    summary: p.summary,
    dateLabel: kind === "EVENT" && p.eventStartsAt ? formatDateTime(when, timeZone) : formatDate(when, timeZone),
    dateTime: when.toISOString(),
    parts: dateParts(when, timeZone),
    pinned: p.isPinned,
    imageSrc: p.coverFileId ? fileSrc(p.coverFileId) : null,
    location: kind === "EVENT" ? p.eventLocation : null,
  };
}

/**
 * Phase 8C-M2 — /notices, /news, /events: published rows only (cached, publish window re-checked on read), 12 per page.
 * Notices are a register by month, news leads with its newest story, events show what is coming and then what is over.
 */
export async function PostListingPage({ kind, page }: { kind: Kind; page: number }) {
  const [{ rows, hasMore }, profile, upcoming] = await Promise.all([
    kind === "EVENT" ? listPastEvents(page) : listPublishedPosts(kind, page),
    getSchoolProfilePublic(),
    kind === "EVENT" && page === 1 ? listUpcomingEvents() : Promise.resolve([]),
  ]);
  const items = rows.map((p) => toPostListItem(kind, p, profile.timezone));
  const coming = upcoming.map((p) => toPostListItem(kind, p, profile.timezone));
  const nothing = items.length === 0 && coming.length === 0;
  return (
    <>
      <PageHeading title={POST_LABEL[kind]} />
      <div className="mx-auto grid w-full max-w-6xl grid-cols-1 gap-10 px-4 py-8 md:py-12">
        {nothing ? (
          page > 1 ? <p className="text-lg">There is nothing on this page.</p> : <NextSteps {...EMPTY[kind]} />
        ) : kind === "NOTICE" ? (
          <NoticeRegister items={items} />
        ) : kind === "NEWS" ? (
          <NewsPage items={items} />
        ) : (
          <>
            {page === 1 && (
              <section aria-labelledby="upcoming" className="grid grid-cols-1 gap-4">
                <h2 id="upcoming" className="text-2xl font-bold text-primary md:text-[2rem]">
                  Upcoming
                </h2>
                {coming.length > 0 ? <EventList items={coming} /> : <p className="text-lg">Nothing is planned on the calendar right now.</p>}
              </section>
            )}
            {items.length > 0 && (
              <section aria-labelledby="earlier" className="grid grid-cols-1 gap-4">
                <h2 id="earlier" className="text-2xl font-bold text-primary">
                  Earlier events
                </h2>
                <EventList items={items} past />
              </section>
            )}
          </>
        )}
        <Pager basePath={POST_AREA[kind]} page={page} hasMore={hasMore} />
      </div>
    </>
  );
}

/** Phase 8C-M2 — one published notice / news item / event; anything else (draft, expired, unknown) → 404. */
export async function PostDetailPage({ kind, slug }: { kind: Kind; slug: string }) {
  const [post, profile] = await Promise.all([getPublishedPost(kind, slug), getSchoolProfilePublic()]);
  if (!post) notFound();
  const tz = profile.timezone;
  return (
    <article className="flex flex-1 flex-col">
      <PageHeading title={post.title} intro={post.summary}>
        <dl className="mt-4 grid gap-2 text-sm text-muted-foreground">
          {kind === "EVENT" && post.eventStartsAt ? (
            <div className="flex flex-wrap items-center gap-2">
              <dt>
                <CalendarDays aria-hidden="true" className="size-4" />
                <span className="sr-only">When</span>
              </dt>
              <dd>
                <time dateTime={post.eventStartsAt.toISOString()}>{formatDateTime(post.eventStartsAt, tz)}</time>
                {post.eventEndsAt && (
                  <>
                    {" – "}
                    <time dateTime={post.eventEndsAt.toISOString()}>{formatDateTime(post.eventEndsAt, tz)}</time>
                  </>
                )}
              </dd>
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-2">
              <dt>Published</dt>
              <dd>
                <time dateTime={post.publishAt.toISOString()}>{formatDate(post.publishAt, tz)}</time>
              </dd>
            </div>
          )}
          {kind === "EVENT" && post.eventLocation && (
            <div className="flex flex-wrap items-center gap-2">
              <dt>
                <MapPin aria-hidden="true" className="size-4" />
                <span className="sr-only">Where</span>
              </dt>
              <dd className="break-words">{post.eventLocation}</dd>
            </div>
          )}
        </dl>
      </PageHeading>
      <div className="mx-auto grid w-full max-w-6xl grid-cols-1 gap-6 px-4 py-8 md:py-12">
        {post.coverFileId && (
          <SiteImage src={fileSrc(post.coverFileId)} alt="" priority sizes="(min-width: 768px) 48rem, 100vw" className="aspect-[3/2] w-full max-w-3xl bg-muted object-contain" />
        )}
        <RichText text={post.body} />
        <p>
          <Link href={POST_AREA[kind]} className={BACK}>
            All {POST_LABEL[kind].toLowerCase()}
          </Link>
        </p>
      </div>
    </article>
  );
}

/** Title and description of a detail page; nothing published → the area's name (the page itself answers 404). */
export async function postMetadata(kind: Kind, slug: string) {
  const post = await getPublishedPost(kind, slug);
  if (!post) return { title: POST_LABEL[kind] };
  return publicMetadata({ path: `${POST_AREA[kind]}/${post.slug}`, title: post.title, description: post.summary, image: post.coverFileId ? fileSrc(post.coverFileId) : null });
}
