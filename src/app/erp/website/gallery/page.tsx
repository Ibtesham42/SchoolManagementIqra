import Link from "next/link";
import { Images } from "lucide-react";
import { requireAuth } from "@/lib/auth/context";
import { formatDate } from "@/lib/format";
import { listAlbumsForEdit } from "@/modules/cms/cms-gallery.service";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ActionForm } from "@/components/erp/action-form";
import { NotPermitted } from "@/components/erp/not-permitted";
import { PageHeader } from "@/components/erp/page-header";
import { createAlbumAction } from "../actions";
import { websiteAccess } from "../access";
import { BackLink } from "../back-link";
import { contentState, STATE_LABEL } from "../labels";
import { AlbumFields } from "./album-fields";

export const metadata = { title: "Website gallery" };

/** Phase 8B-M3 — photo albums, newest change first (25 shown). */
export default async function WebsiteGalleryPage() {
  const ctx = await requireAuth();
  const a = websiteAccess(ctx);
  if (!a.read) return <NotPermitted />;
  const list = await listAlbumsForEdit(ctx);
  const now = new Date();
  return (
    <div className="grid gap-4">
      <BackLink href="/erp/website">Website</BackLink>
      <PageHeader title="Gallery" description="Albums of photos. An album needs at least one photo before it can be published." />
      <Card>
        <CardContent>
          {list.rows.length === 0 ? (
            <p className="text-sm text-muted-foreground">No albums yet.</p>
          ) : (
            <ul className="divide-y">
              {list.rows.map((al) => {
                const st = contentState(al.status, al.publishAt, null, now);
                return (
                  <li key={al.id} className="flex flex-wrap items-center justify-between gap-2 py-3">
                    <div className="grid gap-0.5">
                      <Link href={`/erp/website/gallery/${encodeURIComponent(al.id)}`} className="inline-flex min-h-11 items-center gap-2 font-medium underline pointer-fine:min-h-9">
                        <Images className="size-4" aria-hidden="true" /> {al.title}
                      </Link>
                      <span className="text-xs text-muted-foreground">
                        {al._count.images} photo{al._count.images === 1 ? "" : "s"}
                        {al.occasionOn ? ` · ${formatDate(al.occasionOn, "UTC")}` : ""}
                      </span>
                    </div>
                    <Badge variant={st === "LIVE" ? "default" : "secondary"}>{STATE_LABEL[st]}</Badge>
                  </li>
                );
              })}
            </ul>
          )}
          {list.total > list.rows.length && <p className="mt-2 text-xs text-muted-foreground">Showing the {list.rows.length} most recently changed of {list.total} albums.</p>}
        </CardContent>
      </Card>
      {a.edit && (
        <Card>
          <CardHeader>
            <CardTitle>
              <h2>New album</h2>
            </CardTitle>
            <CardDescription>Create the album, then add photos to it.</CardDescription>
          </CardHeader>
          <CardContent>
            <ActionForm action={createAlbumAction} submit="Create album" keep>
              <AlbumFields />
            </ActionForm>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
