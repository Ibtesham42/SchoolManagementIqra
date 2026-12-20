import Link from "next/link";
import { requireAuth } from "@/lib/auth/context";
import { formatDateTime } from "@/lib/format";
import { ensureSystemPages, listPages } from "@/modules/cms/cms.service";
import { getSchoolTimezone } from "@/modules/settings/settings.public";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { NotPermitted } from "@/components/erp/not-permitted";
import { PageHeader } from "@/components/erp/page-header";
import { websiteAccess } from "../access";
import { BackLink } from "../back-link";

export const metadata = { title: "Website pages" };

/** Phase 8B-M3 — the website's pages. The fixed pages (Home, About, …) are created empty on first visit by an editor. */
export default async function WebsitePagesPage() {
  const ctx = await requireAuth();
  const a = websiteAccess(ctx);
  if (!a.read) return <NotPermitted />;
  if (a.edit) await ensureSystemPages(ctx);
  const [pages, tz] = await Promise.all([listPages(ctx), getSchoolTimezone()]);
  return (
    <div className="grid gap-4">
      <BackLink href="/erp/website">Website</BackLink>
      <PageHeader title="Pages" description="Each page is a list of sections. Changes stay in the draft until the page is published again." />
      <Card>
        <CardContent>
          {pages.length === 0 ? (
            <p className="text-sm text-muted-foreground">No pages yet. A website editor opening this screen creates the standard pages.</p>
          ) : (
            <ul className="divide-y">
              {pages.map((p) => (
                <li key={p.id} className="flex flex-wrap items-center justify-between gap-2 py-3">
                  <div className="grid gap-0.5">
                    <Link href={`/erp/website/pages/${encodeURIComponent(p.id)}`} className="inline-flex min-h-11 items-center font-medium underline pointer-fine:min-h-9">
                      {p.title}
                    </Link>
                    <span className="text-xs text-muted-foreground">
                      /{p.slug === "home" ? "" : p.slug} · {p.publishedAt ? `published ${formatDateTime(p.publishedAt, tz)}` : "never published"}
                    </span>
                  </div>
                  <Badge variant={p.publishedAt ? "default" : "secondary"}>{p.publishedAt ? "On the website" : "Not published"}</Badge>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
