import { formatDate } from "@/lib/format";
import { listPublishedAlbums, listPublishedDownloads, listPublishedPosts, listUpcomingEvents, type PublicPage } from "@/modules/cms/cms.public";
import { getSchoolProfilePublic, getWebsiteSettingsPublic } from "@/modules/settings/settings.public";
import { ContactSection } from "@/components/public/sections/contact-section";
import { CtaSection } from "@/components/public/sections/cta-section";
import { DownloadsSection } from "@/components/public/sections/downloads-section";
import { GallerySection } from "@/components/public/sections/gallery-section";
import { HeroSection } from "@/components/public/sections/hero-section";
import { HighlightsSection } from "@/components/public/sections/highlights-section";
import { MediaRow } from "@/components/public/sections/media-row";
import { PostsSection } from "@/components/public/sections/posts-section";
import { TextSection } from "@/components/public/sections/text-section";
import { contactProfile, fileSrc, POST_AREA, POST_LABEL } from "./site-data";

type Section = PublicPage["sections"][number];
type C<T> = T & Record<string, unknown>;

/**
 * Phase 8C-M1 — a published page's sections, in order. Content was re-validated against its schema when the snapshot was
 * read (cms.public toPublicPage), so only known types with valid content reach here. Data sections read published rows
 * only (cached). A banner that comes first is the page's h1 (unless `notFirst`). `layout`: the system page being shown.
 */
export async function PageSections({ sections, layout, notFirst }: { sections: Section[]; layout?: string; notFirst?: boolean }) {
  const [profile, site] = await Promise.all([getSchoolProfilePublic(), getWebsiteSettingsPublic()]);
  const tz = profile.timezone;
  // On Facilities every later banner is one facility; its photo changes sides from one to the next.
  const rowNo = (i: number) => sections.slice(0, i).filter((s, j) => j > 0 && s.type === "hero").length;
  const out = await Promise.all(
    sections.map(async (s, i) => {
      const key = `${i}-${s.type}`;
      switch (s.type) {
        case "hero": {
          const c = s.content as C<{ heading: string; subheading?: string; imageFileId?: string; imageAlt?: string; cta?: { label: string; href: string } }>;
          const imageSrc = c.imageFileId ? fileSrc(c.imageFileId) : undefined;
          if (layout === "facilities" && i > 0) return <MediaRow key={key} heading={c.heading} text={c.subheading} imageSrc={imageSrc} imageAlt={c.imageAlt} cta={c.cta} flip={rowNo(i) % 2 === 1} />;
          return <HeroSection key={key} heading={c.heading} subheading={c.subheading} imageSrc={imageSrc} imageAlt={c.imageAlt} cta={c.cta} first={i === 0 && !notFirst} />;
        }
        case "rich_text": {
          const c = s.content as C<{ heading?: string; body: string }>;
          return <TextSection key={key} heading={c.heading} body={c.body} />;
        }
        case "highlights": {
          const c = s.content as C<{ heading?: string; items: { title: string; text: string }[] }>;
          return <HighlightsSection key={key} heading={c.heading} items={c.items} layout={layout === "academics" ? "rows" : layout === "staff" ? "names" : "columns"} />;
        }
        case "latest_posts": {
          const c = s.content as C<{ heading?: string; kind: "NOTICE" | "NEWS" | "EVENT"; count: number }>;
          const rows = c.kind === "EVENT" ? await listUpcomingEvents() : (await listPublishedPosts(c.kind, 1)).rows;
          const posts = rows.slice(0, c.count).map((p) => {
            const when = c.kind === "EVENT" && p.eventStartsAt ? p.eventStartsAt : p.publishAt;
            return { href: `${POST_AREA[c.kind]}/${encodeURIComponent(p.slug)}`, title: p.title, summary: p.summary, dateLabel: formatDate(when, tz), dateTime: when.toISOString(), pinned: p.isPinned, imageSrc: p.coverFileId ? fileSrc(p.coverFileId) : null, location: c.kind === "EVENT" ? p.eventLocation : null };
          });
          const empty = { NOTICE: "No notices at the moment.", NEWS: "No news yet.", EVENT: "No upcoming events." }[c.kind];
          return <PostsSection key={key} heading={c.heading} label={POST_LABEL[c.kind]} posts={posts} moreHref={POST_AREA[c.kind]} emptyText={empty} />;
        }
        case "downloads": {
          const c = s.content as C<{ heading?: string; category?: string }>;
          const rows = (await listPublishedDownloads()).filter((d) => !c.category || d.category === c.category);
          return <DownloadsSection key={key} heading={c.heading} rows={rows.map((d) => ({ href: fileSrc(d.fileId), title: d.title, description: d.description }))} />;
        }
        case "gallery": {
          const c = s.content as C<{ heading?: string; count: number }>;
          const { rows } = await listPublishedAlbums(1);
          const albums = rows.slice(0, c.count).map((a) => ({ href: `/gallery/${encodeURIComponent(a.slug)}`, title: a.title, imageSrc: a.coverFileId ? fileSrc(a.coverFileId) : null, imageAlt: a.coverAlt ?? "" }));
          return <GallerySection key={key} heading={c.heading} albums={albums} />;
        }
        case "call_to_action": {
          const c = s.content as C<{ heading: string; text?: string; cta: { label: string; href: string } }>;
          return <CtaSection key={key} heading={c.heading} text={c.text} cta={c.cta} />;
        }
        case "contact_details": {
          const c = s.content as C<{ heading?: string; showMap: boolean }>;
          return <ContactSection key={key} heading={c.heading} profile={contactProfile(profile)} mapSrc={c.showMap ? site.mapEmbedUrl : null} />;
        }
        default:
          return null;
      }
    }),
  );
  return <>{out}</>;
}
