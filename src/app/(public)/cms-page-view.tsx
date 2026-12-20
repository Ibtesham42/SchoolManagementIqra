import Link from "next/link";
import { getPublishedPage } from "@/modules/cms/cms.public";
import { getSchoolProfilePublic, getWebsiteSettingsPublic } from "@/modules/settings/settings.public";
import { ContactSection } from "@/components/public/sections/contact-section";
import { PageSections } from "./page-sections";
import { contactProfile } from "./site-data";

/**
 * Phase 8C-M1 — one system page (about, academics, admissions, contact) from its PUBLISHED snapshot only. Unpublished →
 * a plain "not published yet" page (the contact page still shows the school's contact details from settings and the map,
 * which are not CMS content). Never a draft, never invented text.
 */
export async function CmsPageView({ slug, fallbackTitle }: { slug: string; fallbackTitle: string }) {
  const page = await getPublishedPage(slug);
  const bannerFirst = page?.sections[0]?.type === "hero";
  return (
    <>
      {!bannerFirst && (
        <div className="border-b bg-muted/40">
          <div className="mx-auto max-w-6xl px-4 py-8">
            <h1 className="text-3xl font-bold tracking-tight">{page?.title ?? fallbackTitle}</h1>
            {page?.description && <p className="mt-2 max-w-3xl text-lg text-muted-foreground">{page.description}</p>}
          </div>
        </div>
      )}
      {page && page.sections.length > 0 ? <PageSections sections={page.sections} /> : slug === "contact" ? <ContactFallback /> : <NotPublished />}
    </>
  );
}

async function ContactFallback() {
  const [profile, site] = await Promise.all([getSchoolProfilePublic(), getWebsiteSettingsPublic()]);
  return <ContactSection profile={contactProfile(profile)} mapSrc={site.mapEmbedUrl} />;
}

function NotPublished() {
  return (
    <div className="mx-auto w-full max-w-6xl px-4 py-8">
      <p className="text-muted-foreground">This page has not been published yet.</p>
      <p className="mt-4 flex flex-wrap gap-x-6">
        <Link href="/" className="inline-flex min-h-11 items-center font-medium text-primary underline-offset-4 hover:underline">
          Home page
        </Link>
        <Link href="/contact" className="inline-flex min-h-11 items-center font-medium text-primary underline-offset-4 hover:underline">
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
