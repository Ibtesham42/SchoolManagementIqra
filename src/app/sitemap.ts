import type { MetadataRoute } from "next";
import { siteUrl } from "@/lib/site-url";
import { getPublishedPage, listPublishedIndex } from "@/modules/cms/cms.public";
import { SYSTEM_PAGES } from "@/modules/cms/cms.rules";

export const dynamic = "force-dynamic";

/** Pages that have something to read whatever is published. */
const ALWAYS = ["/", "/admissions", "/contact", "/notices", "/news", "/events", "/gallery", "/downloads", "/verify"];

/** Published content only (cached reads). If the database can't be reached, the fixed pages are still listed. */
export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const fixed = ALWAYS.map((p) => ({ url: siteUrl(p) }));
  try {
    const [index, pages] = await Promise.all([listPublishedIndex(), Promise.all(SYSTEM_PAGES.map((p) => getPublishedPage(p.slug)))]);
    const written = pages.flatMap((p) => (p && p.sections.length > 0 && !ALWAYS.includes(`/${p.slug}`) && p.slug !== "home" ? [{ url: siteUrl(`/${p.slug}`), lastModified: p.publishedAt }] : []));
    return [...fixed, ...written, ...index.filter((e) => e.area !== "Downloads").map((e) => ({ url: siteUrl(e.href), lastModified: e.publishAt }))];
  } catch {
    return fixed;
  }
}
