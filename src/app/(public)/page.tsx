import type { Metadata } from "next";
import Link from "next/link";
import { getPublishedPage } from "@/modules/cms/cms.public";
import { getSchoolProfilePublic } from "@/modules/settings/settings.public";
import { SchoolContact } from "@/components/public/school-contact";
import { PageSections } from "./page-sections";
import { contactProfile } from "./site-data";

export async function generateMetadata(): Promise<Metadata> {
  const [page, profile] = await Promise.all([getPublishedPage("home"), getSchoolProfilePublic()]);
  return { title: { absolute: profile.name }, description: page?.description ?? undefined };
}

/**
 * Phase 8C-M1 — the public home page: the PUBLISHED "home" snapshot. With nothing published (P8-O8, owner-approved
 * 2026-12-16) it shows the school profile from settings — name, address, phones, email — and the sign-in link.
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
  return (
    <div className="mx-auto grid w-full max-w-3xl gap-6 px-4 py-12 text-center sm:py-16">
      <h1 className="text-3xl font-bold tracking-tight text-balance sm:text-4xl">{profile.name}</h1>
      <SchoolContact profile={contactProfile(profile)} className="mx-auto grid gap-3 text-left" />
      <p>
        <Link href="/login" className="inline-flex min-h-11 items-center rounded-md bg-primary px-5 font-medium text-primary-foreground hover:bg-primary/90 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none">
          Portal sign in
        </Link>
      </p>
    </div>
  );
}
