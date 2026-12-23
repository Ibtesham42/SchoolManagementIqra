import type { Metadata } from "next";
import { getPublishedPage, listPublishedAlbums, listPublishedPosts, listUpcomingEvents } from "@/modules/cms/cms.public";
import { getSchoolProfilePublic } from "@/modules/settings/settings.public";
import { WelcomeHome } from "@/components/public/welcome-home";
import { pageExcerpt } from "./excerpt";
import { PageSections } from "./page-sections";
import { toPostListItem } from "./post-views";
import { fileSrc } from "./site-data";

export async function generateMetadata(): Promise<Metadata> {
  const [page, profile] = await Promise.all([getPublishedPage("home"), getSchoolProfilePublic()]);
  return { title: { absolute: profile.name }, description: page?.description ?? undefined };
}

/**
 * Phase 8C-M1 — the public home page: the PUBLISHED "home" snapshot. With nothing published it is put together from
 * whatever else is published (notices, news, events, albums, the opening of the Principal's and About pages), links to the
 * public pages and the contact details in settings (owner request 2026-12-23, replacing P8-O8's sign-in link). Nothing about the school is invented.
 */
export default async function HomePage() {
  const [page, profile] = await Promise.all([getPublishedPage("home"), getSchoolProfilePublic()]);
  if (page && page.sections.length > 0) {
    return (
      <>
        {page.sections[0]?.type !== "hero" && <h1 className="sr-only">{profile.name}</h1>}
        <PageSections sections={page.sections} />
      </>
    );
  }
  const place = [profile.address?.city, profile.address?.state].filter((x) => !!x && x.trim() !== "").join(", ");
  const [notices, news, events, albums, principal, about] = await Promise.all([
    listPublishedPosts("NOTICE", 1),
    listPublishedPosts("NEWS", 1),
    listUpcomingEvents(),
    listPublishedAlbums(1),
    getPublishedPage("principal-message"),
    getPublishedPage("about"),
  ]);
  const tz = profile.timezone;
  const cover = albums.rows.find((a) => a.coverFileId);
  return (
    <>
      <WelcomeHome
        schoolName={profile.name}
        place={place || null}
        photo={cover?.coverFileId ? { src: fileSrc(cover.coverFileId), alt: cover.coverAlt ?? "" } : null}
        notices={notices.rows.slice(0, 4).map((p) => toPostListItem("NOTICE", p, tz))}
        news={news.rows.slice(0, 3).map((p) => toPostListItem("NEWS", p, tz))}
        events={events.slice(0, 3).map((p) => toPostListItem("EVENT", p, tz))}
        principal={pageExcerpt(principal)}
        about={pageExcerpt(about)}
      />
      <PageSections
        sections={[
          ...(albums.rows.length > 0 ? [{ type: "gallery" as const, content: { heading: "Photo gallery", count: 4 } }] : []),
          { type: "call_to_action", content: { heading: "Thinking of joining us?", text: "Send an admission enquiry and the admission office will contact you.", cta: { label: "Send an enquiry", href: "/admissions#enquiry" } } },
          { type: "contact_details", content: { heading: "Contact us", showMap: true } },
        ]}
      />
    </>
  );
}
