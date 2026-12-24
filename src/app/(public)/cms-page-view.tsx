import { getMenu, getPublishedPage, type PublicPage } from "@/modules/cms/cms.public";
import { NextSteps } from "@/components/public/next-steps";
import { PageHeading } from "@/components/public/page-heading";
import { RichText } from "@/components/public/rich-text";
import { SectionLinks } from "@/components/public/section-links";
import { SiteImage } from "@/components/public/site-image";
import { DEFAULT_HEADER_MENU, menuOrDefault, sectionLinks } from "./default-menu";
import { publicMetadata } from "./page-meta";
import { PageSections } from "./page-sections";
import { fileSrc } from "./site-data";

type Hero = { heading: string; subheading?: string; imageFileId?: string; imageAlt?: string; cta?: { label: string; href: string } };
type Link = { href: string; label: string };

/**
 * Phase 8C-M1 — one system page from its PUBLISHED snapshot only. Unpublished → what the page is for and where to go
 * instead (admissions goes straight to its enquiry form). Never a draft, never invented text.
 *
 * Each page has its own shape (owner request 2026-12-24): the Principal's message is a letter with a portrait, About and
 * History are articles, Facilities alternates photos and text, Academics is a table of classes, Our staff a list of names.
 */
export async function CmsPageView({ slug, fallbackTitle, jump }: { slug: string; fallbackTitle: string; jump?: Link }) {
  const [page, menu] = await Promise.all([getPublishedPage(slug), getMenu("HEADER").catch(() => [])]);
  const path = `/${slug}`;
  const nav = <SectionLinks links={sectionLinks(menuOrDefault(menu, DEFAULT_HEADER_MENU), path)} path={path} />;
  if (page && page.sections.length > 0 && slug === "principal-message") {
    return (
      <>
        {nav}
        <Letter page={page} />
      </>
    );
  }
  const written = page && page.sections.length > 0;
  const bannerFirst = page?.sections[0]?.type === "hero";
  return (
    <>
      {!bannerFirst && (
        <PageHeading title={page?.title ?? fallbackTitle} intro={page?.description}>
          {jump && <JumpLink {...jump} />}
        </PageHeading>
      )}
      {nav}
      {bannerFirst && jump && (
        <div className="mx-auto w-full max-w-6xl px-4 pt-4">
          <JumpLink {...jump} />
        </div>
      )}
      {written ? <PageSections sections={page.sections} layout={slug} /> : slug === "admissions" ? null : <NotPublished slug={slug} />}
    </>
  );
}

function JumpLink({ href, label }: Link) {
  return (
    <p className="mt-3">
      <a href={href} className="inline-flex min-h-11 items-center font-semibold text-primary underline underline-offset-4 focus-visible:ring-3 focus-visible:ring-ring focus-visible:outline-none">
        {label}
      </a>
    </p>
  );
}

/** The Principal's message: portrait (the page's banner photo) beside the letter; anything else on the page follows. */
function Letter({ page }: { page: PublicPage }) {
  const first = page.sections[0]?.type === "hero" ? (page.sections[0].content as Hero) : null;
  const after = first ? page.sections.slice(1) : page.sections;
  const end = after.findIndex((s) => s.type !== "rich_text");
  const letter = end === -1 ? after : after.slice(0, end);
  const rest = end === -1 ? [] : after.slice(end);
  const photo = first?.imageFileId ? fileSrc(first.imageFileId) : null;
  return (
    <>
      <article className={`mx-auto grid w-full max-w-6xl grid-cols-1 gap-7 px-4 py-9 md:py-16 ${photo ? "md:grid-cols-[17rem_minmax(0,1fr)] md:gap-14 lg:grid-cols-[21rem_minmax(0,1fr)]" : ""}`}>
        {photo && (
          <div>
            <SiteImage src={photo} alt={first?.imageAlt ?? ""} priority sizes="(min-width: 768px) 21rem, 70vw" className="aspect-[4/5] w-3/4 max-w-xs object-cover md:w-full md:max-w-none" />
          </div>
        )}
        <div className="min-w-0">
          <h1 className="text-[2.1rem] leading-tight font-bold text-balance break-words text-primary md:text-5xl">{page.title}</h1>
          {first && first.heading !== page.title && <p className="mt-2 font-display text-2xl leading-snug break-words">{first.heading}</p>}
          {(first?.subheading ?? page.description) && <p className="mt-2 text-lg text-muted-foreground">{first?.subheading ?? page.description}</p>}
          <div className="mt-6 grid gap-6 border-t pt-6">
            {letter.map((s, i) => {
              const c = s.content as { heading?: string; body: string };
              return (
                <div key={i}>
                  {c.heading && <h2 className="mb-2 text-2xl font-bold break-words">{c.heading}</h2>}
                  <RichText text={c.body} className="grid max-w-[62ch] grid-cols-1 gap-5 text-lg leading-[1.75] break-words md:text-xl md:leading-[1.7]" />
                </div>
              );
            })}
          </div>
        </div>
      </article>
      {rest.length > 0 && <PageSections sections={rest} notFirst />}
    </>
  );
}

/** For each page: what it will hold, and the pages that already answer the likely question. */
const EMPTY: Record<string, { lead: string; links: Link[] }> = {
  about: { lead: "The school has not written this page yet. For now, you can call or visit the office.", links: [{ href: "/contact", label: "Contact the school" }, { href: "/gallery", label: "Photos" }] },
  "principal-message": { lead: "The Principal's message has not been published yet.", links: [{ href: "/about", label: "About us" }, { href: "/notices", label: "Notices from the school" }] },
  "history-vision": { lead: "The school's history and vision have not been published yet.", links: [{ href: "/about", label: "About us" }, { href: "/principal-message", label: "Principal's message" }] },
  facilities: { lead: "The list of facilities has not been published yet. You can ask the office what the school offers.", links: [{ href: "/contact", label: "Contact the school" }, { href: "/gallery", label: "Photos" }] },
  staff: { lead: "The staff list has not been published yet.", links: [{ href: "/contact", label: "Contact the school" }, { href: "/principal-message", label: "Principal's message" }] },
  academics: { lead: "Details of classes and subjects have not been published yet.", links: [{ href: "/admissions", label: "Ask about admission to a class" }, { href: "/downloads", label: "Forms and lists" }] },
};

function NotPublished({ slug }: { slug: string }) {
  const e = EMPTY[slug] ?? { lead: "This page has not been published yet.", links: [{ href: "/", label: "Home page" }, { href: "/contact", label: "Contact the school" }] };
  return (
    <div className="mx-auto w-full max-w-6xl px-4 py-9 md:py-14">
      <NextSteps {...e} />
    </div>
  );
}

/** Title, description and share preview for a system page from its snapshot. Nothing written yet → not for search engines. */
export async function cmsPageMetadata(slug: string, fallbackTitle: string) {
  const page = await getPublishedPage(slug);
  const image = (page?.sections.find((s) => s.type === "hero" && (s.content as Hero).imageFileId)?.content as Hero | undefined)?.imageFileId;
  const alwaysUseful = slug === "admissions" || slug === "contact";
  return publicMetadata({ path: `/${slug}`, title: page?.title ?? fallbackTitle, description: page?.description, image: image ? fileSrc(image) : null, index: alwaysUseful || !!page?.sections.length });
}
