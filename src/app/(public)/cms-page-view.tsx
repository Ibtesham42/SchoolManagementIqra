import Link from "next/link";
import { getMenu, getPublishedPage } from "@/modules/cms/cms.public";
import { getSchoolProfilePublic, getWebsiteSettingsPublic } from "@/modules/settings/settings.public";
import { PageHeading } from "@/components/public/page-heading";
import { SectionLinks } from "@/components/public/section-links";
import { ContactSection } from "@/components/public/sections/contact-section";
import { DEFAULT_HEADER_MENU, menuOrDefault, sectionLinks } from "./default-menu";
import { PageSections } from "./page-sections";
import { contactProfile } from "./site-data";

/**
 * Phase 8C-M1 — one system page (about, academics, admissions, contact) from its PUBLISHED snapshot only. Unpublished →
 * a plain "not published yet" page (the contact page still shows the school's contact details from settings and the map,
 * which are not CMS content; admissions goes straight to its enquiry form). Never a draft, never invented text.
 */
export async function CmsPageView({ slug, fallbackTitle }: { slug: string; fallbackTitle: string }) {
  const [page, menu] = await Promise.all([getPublishedPage(slug), getMenu("HEADER").catch(() => [])]);
  const path = `/${slug}`;
  const bannerFirst = page?.sections[0]?.type === "hero";
  return (
    <>
      {!bannerFirst && <PageHeading title={page?.title ?? fallbackTitle} intro={page?.description} />}
      <SectionLinks links={sectionLinks(menuOrDefault(menu, DEFAULT_HEADER_MENU), path)} path={path} />
      {page && page.sections.length > 0 ? <PageSections sections={page.sections} /> : slug === "contact" ? <ContactFallback /> : slug === "admissions" ? null : <NotPublished />}
    </>
  );
}

async function ContactFallback() {
  const [profile, site] = await Promise.all([getSchoolProfilePublic(), getWebsiteSettingsPublic()]);
  return <ContactSection profile={contactProfile(profile)} mapSrc={site.mapEmbedUrl} />;
}

function NotPublished() {
  return (
    <div className="mx-auto w-full max-w-6xl px-4 py-9 md:py-14">
      <p className="max-w-prose text-lg">This page has not been published yet.</p>
      <p className="mt-1 max-w-prose text-muted-foreground">Please check again later, or ask the school office.</p>
      <p className="mt-4 flex flex-wrap gap-x-6">
        <Link href="/" className="inline-flex min-h-11 items-center font-medium text-primary underline underline-offset-4">
          Home page
        </Link>
        <Link href="/contact" className="inline-flex min-h-11 items-center font-medium text-primary underline underline-offset-4">
          Contact the school
        </Link>
      </p>
    </div>
  );
}

/** Title / description for a system page from its snapshot (or the default title). */
export async function cmsPageMetadata(slug: string, fallbackTitle: string) {
  const page = await getPublishedPage(slug);
  return { title: page?.title ?? fallbackTitle, description: page?.description ?? undefined };
}
