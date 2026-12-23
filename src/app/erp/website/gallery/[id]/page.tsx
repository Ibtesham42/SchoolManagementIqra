import { DOCUMENT_MAX_LABEL } from "@/lib/storage/upload-limits";
import { notFound } from "next/navigation";
import { Archive, ArrowDown, ArrowUp, Trash2, Upload } from "lucide-react";
import { requireAuth } from "@/lib/auth/context";
import { NotFoundError } from "@/lib/errors";
import { CMS_UPLOAD_MESSAGES, isUploadCode } from "@/lib/http/upload-errors";
import { utcToLocalDateTime } from "@/lib/zoned-time";
import { getAlbumForEdit } from "@/modules/cms/cms-gallery.service";
import { getSchoolTimezone } from "@/modules/settings/settings.public";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ActionForm } from "@/components/erp/action-form";
import { ConfirmAction } from "@/components/erp/confirm-action";
import { TextField } from "@/components/erp/form";
import { NotPermitted } from "@/components/erp/not-permitted";
import { archiveAlbumAction, deleteAlbumAction, moveAlbumImageAction, publishAlbumAction, removeAlbumImageAction, updateAlbumAction, updateAlbumImageAction } from "../../actions";
import { websiteAccess } from "../../access";
import { BackLink } from "../../back-link";
import { DoneNotice } from "../../done-notice";
import { FILE_INPUT } from "../../fields";
import { InlineAction } from "../../inline-action";
import { contentState, STATE_LABEL } from "../../labels";
import { AlbumFields } from "../album-fields";

export const metadata = { title: "Website album" };

/** Phase 8B-M3 — one album: photos (upload with description, edit, reorder with up/down, remove), details, publish. */
export default async function EditAlbumPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const ctx = await requireAuth();
  const a = websiteAccess(ctx);
  if (!a.read) return <NotPermitted />;
  const [{ id }, sp, tz] = await Promise.all([params, searchParams, getSchoolTimezone()]);
  const al = await getAlbumForEdit(ctx, id).catch((e: unknown) => {
    if (e instanceof NotFoundError) notFound();
    throw e;
  });
  const st = contentState(al.status, al.publishAt, null);
  const ref = { id: al.id, version: String(al.version) };
  const img = (imageId: string) => ({ albumId: al.id, version: String(al.version), imageId });
  const editable = a.edit && a.canEdit(al.status);
  const upload = isUploadCode(sp.upload) ? sp.upload : null;

  return (
    <div className="mx-auto grid max-w-4xl gap-4">
      <BackLink href="/erp/website/gallery">Gallery</BackLink>
      <DoneNotice code={sp.done} />
      {upload && (
        <Alert variant={upload === "ok" ? "default" : "destructive"}>
          <AlertDescription role={upload === "ok" ? "status" : "alert"}>{upload === "ok" ? "Photo added." : CMS_UPLOAD_MESSAGES[upload]}</AlertDescription>
        </Alert>
      )}
      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <CardTitle>
              <h1 className="text-xl">{al.title}</h1>
            </CardTitle>
            <Badge variant={st === "LIVE" ? "default" : "secondary"}>{STATE_LABEL[st]}</Badge>
          </div>
          <CardDescription>
            {al.images.length} photo{al.images.length === 1 ? "" : "s"} · web address ends in /{al.slug}
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-wrap gap-2">
          {a.publish && al.status !== "PUBLISHED" && (
            <InlineAction action={publishAlbumAction} fields={ref} variant="default">
              <Upload aria-hidden="true" /> Publish
            </InlineAction>
          )}
          {a.publish && al.status === "PUBLISHED" && <ConfirmAction label="Archive" icon={<Archive aria-hidden="true" />} title="Archive this album?" description="It is taken off the website; its photos can no longer be opened there." confirmLabel="Archive" action={archiveAlbumAction} fields={ref} />}
          {editable && <ConfirmAction label="Delete album" variant="destructive" icon={<Trash2 aria-hidden="true" />} title="Delete this album?" description="The album and all its photos are removed." confirmLabel="Delete" action={deleteAlbumAction} fields={ref} />}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>
            <h2>Photos</h2>
          </CardTitle>
          <CardDescription>Shown in this order. Every photo needs a short description for visitors who can&apos;t see it.</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-3">
          {al.images.length === 0 ? (
            <p className="text-sm text-muted-foreground">No photos yet.</p>
          ) : (
            <ol className="grid gap-3 sm:grid-cols-2">
              {al.images.map((im, i) => (
                <li key={im.id} className="grid gap-2 rounded-lg border p-3">
                  {/* eslint-disable-next-line @next/next/no-img-element -- staff preview through the authorized file route */}
                  <img src={`/api/v1/files/${encodeURIComponent(im.fileId)}`} alt={im.altText} className="aspect-video w-full rounded object-cover" loading="lazy" />
                  {editable ? (
                    <>
                      <ActionForm action={updateAlbumImageAction} submit="Save description" variant="outline" keep>
                        {Object.entries(img(im.id)).map(([k, val]) => (
                          <input key={k} type="hidden" name={k} value={val} />
                        ))}
                        <TextField id={`alt-${im.id}`} label={`Photo ${i + 1}: description`} name="altText" defaultValue={im.altText} maxLength={200} required />
                        <TextField id={`cap-${im.id}`} label="Caption (optional)" name="caption" defaultValue={im.caption ?? ""} maxLength={200} />
                      </ActionForm>
                      <div className="flex flex-wrap items-center gap-1">
                        {i > 0 && (
                          <InlineAction action={moveAlbumImageAction} fields={{ ...img(im.id), direction: "up" }} size="icon" label={`Move photo ${i + 1} earlier`}>
                            <ArrowUp aria-hidden="true" />
                          </InlineAction>
                        )}
                        {i < al.images.length - 1 && (
                          <InlineAction action={moveAlbumImageAction} fields={{ ...img(im.id), direction: "down" }} size="icon" label={`Move photo ${i + 1} later`}>
                            <ArrowDown aria-hidden="true" />
                          </InlineAction>
                        )}
                        <ConfirmAction label="Remove" variant="destructive" icon={<Trash2 aria-hidden="true" />} title="Remove this photo?" description="It is removed from the album." confirmLabel="Remove" action={removeAlbumImageAction} fields={img(im.id)} />
                      </div>
                    </>
                  ) : (
                    <p className="text-sm">
                      {i + 1}. {im.altText}
                      {im.caption ? ` — ${im.caption}` : ""}
                    </p>
                  )}
                </li>
              ))}
            </ol>
          )}
          {editable && (
            <form method="post" encType="multipart/form-data" action={`/api/v1/cms/albums/${encodeURIComponent(al.id)}/images`} className="grid gap-3 rounded-lg border border-dashed p-3">
              <input type="hidden" name="version" value={String(al.version)} />
              <h3 className="font-medium">Add a photo</h3>
              <label htmlFor="photo-file" className="text-sm font-medium">
                JPEG, PNG or WebP, up to {DOCUMENT_MAX_LABEL} (resized; location and camera details removed)
              </label>
              <input id="photo-file" name="file" type="file" required accept=".jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp" className={FILE_INPUT} />
              <TextField id="new-alt" label="Description" name="altText" maxLength={200} required hint="What the photo shows, for example: Class 5 pupils at the science fair." />
              <TextField id="new-caption" label="Caption (optional)" name="caption" maxLength={200} />
              <Button type="submit" className="justify-self-start">
                Upload photo
              </Button>
            </form>
          )}
        </CardContent>
      </Card>

      {editable && (
        <Card>
          <CardHeader>
            <CardTitle>
              <h2>Album details</h2>
            </CardTitle>
          </CardHeader>
          <CardContent>
            <ActionForm action={updateAlbumAction} submit="Save" keep>
              <input type="hidden" name="id" value={al.id} />
              <input type="hidden" name="version" value={String(al.version)} />
              <AlbumFields d={{ title: al.title, description: al.description, occasionOn: al.occasionOn ? al.occasionOn.toISOString().slice(0, 10) : "", publishAt: al.publishAt ? utcToLocalDateTime(al.publishAt, tz) : "" }} />
            </ActionForm>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
