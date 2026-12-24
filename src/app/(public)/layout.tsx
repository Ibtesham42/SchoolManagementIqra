import type { Metadata } from "next";
import type { ReactNode } from "react";
import { getMenu } from "@/modules/cms/cms.public";
import { getSchoolProfilePublic, getWebsiteSettingsPublic } from "@/modules/settings/settings.public";
import { SiteFooter } from "@/components/public/site-footer";
import { SiteHeader } from "@/components/public/site-header";
import { DEFAULT_FOOTER_MENU, DEFAULT_HEADER_MENU, menuOrDefault } from "./default-menu";
import { contactProfile, fileSrc, socialLinks } from "./site-data";

/** Titles read "Page · School name" (the name comes from settings). */
export async function generateMetadata(): Promise<Metadata> {
  const { name, logoFileId } = await getSchoolProfilePublic();
  return { title: { default: name, template: `%s · ${name}` }, ...(logoFileId ? { icons: { icon: fileSrc(logoFileId), apple: fileSrc(logoFileId) } } : {}) };
}

/**
 * Phase 8C-M1 — the public website frame. Everything comes from settings and published CMS data (cached in process);
 * a menu that is empty or can't be read shows the default navigation rather than failing the page.
 */
export default async function PublicLayout({ children }: { children: ReactNode }) {
  const [profile, site, header, footer] = await Promise.all([
    getSchoolProfilePublic(),
    getWebsiteSettingsPublic(),
    getMenu("HEADER").catch(() => []),
    getMenu("FOOTER").catch(() => []),
  ]);
  return (
    <div className="site flex min-h-dvh flex-col">
      <SiteHeader schoolName={profile.name} logoSrc={profile.logoFileId ? fileSrc(profile.logoFileId) : null} menu={menuOrDefault(header, DEFAULT_HEADER_MENU)} />
      <main id="main" className="flex flex-1 flex-col">
        {children}
      </main>
      <SiteFooter profile={contactProfile(profile)} menu={menuOrDefault(footer, DEFAULT_FOOTER_MENU)} social={socialLinks(site)} />
    </div>
  );
}
