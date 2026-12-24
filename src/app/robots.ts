import type { MetadataRoute } from "next";
import { siteUrl } from "@/lib/site-url";

export const dynamic = "force-dynamic"; // APP_URL is read when asked, not when built

/** Search engines: the public website only. Published photos stay readable so shared links can show them. */
export default function robots(): MetadataRoute.Robots {
  return {
    rules: { userAgent: "*", allow: ["/", "/api/v1/files/"], disallow: ["/erp", "/admin", "/portal", "/api/", "/login", "/activate", "/forgot-password", "/reset-password", "/search"] },
    sitemap: siteUrl("/sitemap.xml"),
  };
}
