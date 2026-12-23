import Link from "next/link";
import { notFound } from "next/navigation";
import { CalendarDays, MapPin } from "lucide-react";
import { formatDate, formatDateTime } from "@/lib/format";
import { getPublishedPost, listPublishedPosts, listUpcomingEvents, type PublicPostSummary } from "@/modules/cms/cms.public";
import { getSchoolProfilePublic } from "@/modules/settings/settings.public";
import { PageHeading } from "@/components/public/page-heading";
import { Pager } from "@/components/public/pager";
import { PostList, type PostListItem } from "@/components/public/post-list";
import { RichText } from "@/components/public/rich-text";
import { fileSrc, POST_AREA, POST_LABEL } from "./site-data";

type Kind = "NOTICE" | "NEWS" | "EVENT";

const EMPTY: Record<Kind, string> = { NOTICE: "No notices at the moment.", NEWS: "No news yet.", EVENT: "No events have been published." };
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
    pinned: p.isPinned,
    imageSrc: p.coverFileId ? fileSrc(p.coverFileId) : null,
    location: kind === "EVENT" ? p.eventLocation : null,
  };
}

/**
 * Phase 8C-M2 — /notices, /news, /events: published rows only (cached, publish window re-checked on read), 12 per
 * page. The events page also leads with the upcoming events on page 1.
 */
export async function PostListingPage({ kind, page }: { kind: Kind; page: number }) {
  const [{ rows, hasMore }, profile, upcoming] = await Promise.all([
    listPublishedPosts(kind, page),
    getSchoolProfilePublic(),
    kind === "EVENT" && page === 1 ? listUpcomingEvents() : Promise.resolve([]),
  ]);
  const tz = profile.timezone;
  return (
    <>
      <PageHeading title={POST_LABEL[kind]} />
      <div className="mx-auto grid w-full max-w-6xl grid-cols-1 gap-10 px-4 py-8 md:py-12">
        {kind === "EVENT" && page === 1 && (
          <section aria-labelledby="upcoming" className="grid grid-cols-1 gap-4">
            <h2 id="upcoming" className="text-2xl font-bold text-primary">
              Upcoming
            </h2>
            <PostList items={upcoming.map((p) => toPostListItem(kind, p, tz))} emptyText="No upcoming events." />
          </section>
        )}
        <section aria-labelledby="all" className="grid grid-cols-1 gap-4">
          {kind === "EVENT" && (
            <h2 id="all" className="text-2xl font-bold text-primary">
              All events
            </h2>
          )}
          {kind !== "EVENT" && (
            <h2 id="all" className="sr-only">
              {POST_LABEL[kind]}
            </h2>
          )}
          <PostList items={rows.map((p) => toPostListItem(kind, p, tz))} emptyText={page > 1 ? "There is nothing on this page." : EMPTY[kind]} />
          <Pager basePath={POST_AREA[kind]} page={page} hasMore={hasMore} />
        </section>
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
          // eslint-disable-next-line @next/next/no-img-element -- PUBLIC cms image through the gated file route
          <img src={fileSrc(post.coverFileId)} alt="" className="aspect-video w-full max-w-3xl rounded-md bg-muted object-contain" />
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
  return post ? { title: post.title, description: post.summary ?? undefined } : { title: POST_LABEL[kind] };
}
