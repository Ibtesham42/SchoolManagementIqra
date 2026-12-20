import Link from "next/link";
import { Pin, Plus } from "lucide-react";
import { requireAuth } from "@/lib/auth/context";
import { formatDateTime } from "@/lib/format";
import { listPostsForEdit } from "@/modules/cms/cms-posts.service";
import { getSchoolTimezone } from "@/modules/settings/settings.public";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { NotPermitted } from "@/components/erp/not-permitted";
import { PageHeader } from "@/components/erp/page-header";
import { websiteAccess } from "../access";
import { BackLink } from "../back-link";
import { contentState, isPostKind, KIND_LABEL, KIND_ONE, STATE_LABEL } from "../labels";

export const metadata = { title: "Website notices, news and events" };

const STATUSES = [
  { value: "", label: "All" },
  { value: "DRAFT", label: "Drafts" },
  { value: "PUBLISHED", label: "Published" },
  { value: "ARCHIVED", label: "Archived" },
] as const;

/** Phase 8B-M3 — notices, news or events (one kind per view), newest change first, 25 per page. */
export default async function WebsitePostsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const ctx = await requireAuth();
  const a = websiteAccess(ctx);
  if (!a.read) return <NotPermitted />;
  const sp = await searchParams;
  const kind = isPostKind(sp.kind) ? sp.kind : "NOTICE";
  const status = sp.status === "DRAFT" || sp.status === "PUBLISHED" || sp.status === "ARCHIVED" ? sp.status : undefined;
  const pageNo = Math.max(1, Number(sp.page) || 1);
  const [list, tz] = await Promise.all([listPostsForEdit(ctx, { kind, status, page: pageNo }), getSchoolTimezone()]);
  const pages = Math.max(1, Math.ceil(list.total / list.pageSize));
  const q = (o: Record<string, string | number | undefined>) => `/erp/website/posts?${new URLSearchParams(Object.entries({ kind, status, ...o }).filter(([, v]) => v !== undefined && v !== "").map(([k, v]) => [k, String(v)]))}`;
  const now = new Date();

  return (
    <div className="grid gap-4">
      <BackLink href="/erp/website">Website</BackLink>
      <PageHeader
        title={KIND_LABEL[kind]}
        description="Drafts are never shown to visitors."
        actions={
          a.edit && (
            <Button asChild>
              <Link href={`/erp/website/posts/new?kind=${kind}`}>
                <Plus aria-hidden="true" /> New {KIND_ONE[kind]}
              </Link>
            </Button>
          )
        }
      />
      <nav aria-label="Kind" className="flex flex-wrap gap-2">
        {(Object.keys(KIND_LABEL) as (keyof typeof KIND_LABEL)[]).map((k) => (
          <Button key={k} asChild variant={k === kind ? "default" : "outline"}>
            <Link href={`/erp/website/posts?kind=${k}`} aria-current={k === kind ? "page" : undefined}>
              {KIND_LABEL[k]}
            </Link>
          </Button>
        ))}
      </nav>
      <nav aria-label="Status" className="flex flex-wrap gap-2">
        {STATUSES.map((s) => (
          <Button key={s.value} asChild variant={(status ?? "") === s.value ? "secondary" : "ghost"}>
            <Link href={q({ status: s.value || undefined, page: undefined })} aria-current={(status ?? "") === s.value ? "page" : undefined}>
              {s.label}
            </Link>
          </Button>
        ))}
      </nav>
      <Card>
        <CardContent>
          {list.rows.length === 0 ? (
            <p className="text-sm text-muted-foreground">Nothing here yet.</p>
          ) : (
            <ul className="divide-y">
              {list.rows.map((p) => {
                const st = contentState(p.status, p.publishAt, p.expiresAt, now);
                return (
                  <li key={p.id} className="flex flex-wrap items-center justify-between gap-2 py-3">
                    <div className="grid gap-0.5">
                      <Link href={`/erp/website/posts/${encodeURIComponent(p.id)}`} className="inline-flex min-h-11 items-center gap-1 font-medium underline pointer-fine:min-h-9">
                        {p.isPinned && <Pin className="size-4" aria-label="Pinned" />}
                        {p.title}
                      </Link>
                      <span className="text-xs text-muted-foreground">
                        {kind === "EVENT" && p.eventStartsAt ? `${formatDateTime(p.eventStartsAt, tz)} · ` : ""}changed {formatDateTime(p.updatedAt, tz)}
                      </span>
                    </div>
                    <Badge variant={st === "LIVE" ? "default" : "secondary"}>{STATE_LABEL[st]}</Badge>
                  </li>
                );
              })}
            </ul>
          )}
        </CardContent>
      </Card>
      {pages > 1 && (
        <nav aria-label="Pages" className="flex items-center justify-between gap-2">
          {pageNo > 1 ? (
            <Button asChild variant="outline">
              <Link href={q({ page: pageNo - 1 })}>Previous</Link>
            </Button>
          ) : (
            <span />
          )}
          <span className="text-sm text-muted-foreground">
            Page {pageNo} of {pages}
          </span>
          {pageNo < pages ? (
            <Button asChild variant="outline">
              <Link href={q({ page: pageNo + 1 })}>Next</Link>
            </Button>
          ) : (
            <span />
          )}
        </nav>
      )}
    </div>
  );
}
