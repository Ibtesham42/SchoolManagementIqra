/** Absolute address of a public page (APP_URL), for the sitemap, canonical links and share previews. */
export function siteUrl(path = "/"): string {
  return new URL(path, process.env.APP_URL || "http://localhost:3000").toString();
}
