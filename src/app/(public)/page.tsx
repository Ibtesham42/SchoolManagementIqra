import type { Metadata } from "next";
import { getPublishedPage, listPublishedAlbums, listPublishedPosts, listUpcomingEvents } from "@/modules/cms/cms.public";
import { getSchoolProfilePublic } from "@/modules/settings/settings.public";
import { WelcomeHome } from "@/components/public/welcome-home";
import { pageExcerpt } from "./excerpt";
import { publicMetadata } from "./page-meta";
import { PageSections } from "./page-sections";
import { toPostListItem } from "./post-views";
import { contactProfile, fileSrc } from "./site-data";

export async function generateMetadata(): Promise<Metadata> {
  const [page, profile] = await Promise.all([getPublishedPage("home"), getSchoolProfilePublic()]);
  const hero = page?.sections.find((s) => s.type === "hero")?.content as { imageFileId?: string } | undefined;
  const cover = hero?.imageFileId ?? (await listPublishedAlbums(1)).rows.find((a) => a.coverFileId)?.coverFileId;
  return publicMetadata({ path: "/", title: profile.name, description: page?.description, image: cover ? fileSrc(cover) : null });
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
  const contact = contactProfile(profile);
  const hasContact = contact.addressLines.length > 0 || contact.phones.length > 0 || !!contact.email;
  const cover = albums.rows.find((a) => a.coverFileId);
  return (
    <>
      <WelcomeHome
        schoolName={profile.name}
        place={place || null}
        phone={contact.phones[0] ?? null}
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
          { type: "call_to_action", content: { heading: "Admission for your child", text: "Tell us your child's name and class. The admission office will contact you.", cta: { label: "Fill the enquiry form", href: "/admissions#enquiry" } } },
          // Nothing to show until the school fills in its address or phone (Settings → School profile).
          ...(hasContact ? [{ type: "contact_details" as const, content: { heading: "Visit or call the school", showMap: true } }] : []),
        ]}
      />
    </>
  );
}
