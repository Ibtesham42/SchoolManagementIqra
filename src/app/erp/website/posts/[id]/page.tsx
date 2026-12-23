import { DOCUMENT_MAX_LABEL } from "@/lib/storage/upload-limits";
import { notFound } from "next/navigation";
import { Archive, ImageIcon, Trash2, Upload } from "lucide-react";
import { requireAuth } from "@/lib/auth/context";
import { NotFoundError } from "@/lib/errors";
import { formatDateTime } from "@/lib/format";
import { CMS_UPLOAD_MESSAGES, isUploadCode } from "@/lib/http/upload-errors";
import { utcToLocalDateTime } from "@/lib/zoned-time";
import { getPostForEdit } from "@/modules/cms/cms-posts.service";
import { getSchoolTimezone } from "@/modules/settings/settings.public";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ActionForm } from "@/components/erp/action-form";
import { ConfirmAction } from "@/components/erp/confirm-action";
import { NotPermitted } from "@/components/erp/not-permitted";
import { archivePostAction, deletePostAction, publishPostAction, removePostCoverAction, updatePostAction } from "../../actions";
import { websiteAccess } from "../../access";
import { BackLink } from "../../back-link";
import { DoneNotice } from "../../done-notice";
import { FILE_INPUT } from "../../fields";
import { InlineAction } from "../../inline-action";
import { contentState, KIND_LABEL, KIND_ONE, STATE_LABEL, type PostKind } from "../../labels";
import { PostFields } from "../post-fields";

export const metadata = { title: "Website post" };

/** Phase 8B-M3 — one notice / news item / event: edit, image, publish / archive, delete. */
export default async function EditPostPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const ctx = await requireAuth();
  const a = websiteAccess(ctx);
  if (!a.read) return <NotPermitted />;
  const [{ id }, sp, tz] = await Promise.all([params, searchParams, getSchoolTimezone()]);
  const p = await getPostForEdit(ctx, id).catch((e: unknown) => {
    if (e instanceof NotFoundError) notFound();
    throw e;
  });
  const kind = p.kind as PostKind;
  const st = contentState(p.status, p.publishAt, p.expiresAt);
  const ref = { id: p.id, version: String(p.version) };
  const editable = a.canEdit(p.status);
  const local = (d: Date | null) => (d ? utcToLocalDateTime(d, tz) : "");
  const upload = isUploadCode(sp.upload) ? sp.upload : null;

  return (
    <div className="mx-auto grid max-w-3xl gap-4">
      <BackLink href={`/erp/website/posts?kind=${kind}`}>{KIND_LABEL[kind]}</BackLink>
      <DoneNotice code={sp.done} />
      {upload && (
        <Alert variant={upload === "ok" ? "default" : "destructive"}>
          <AlertDescription role={upload === "ok" ? "status" : "alert"}>{CMS_UPLOAD_MESSAGES[upload]}</AlertDescription>
        </Alert>
      )}
      {sp.saved === "created" && (
        <Alert>
          <AlertDescription role="status">Draft saved. It is not on the website until it is published.</AlertDescription>
        </Alert>
      )}
      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <CardTitle>
              <h1 className="text-xl">{p.title}</h1>
            </CardTitle>
            <Badge variant={st === "LIVE" ? "default" : "secondary"}>{STATE_LABEL[st]}</Badge>
          </div>
          <CardDescription>
            {KIND_ONE[kind]} · web address ends in /{p.slug}
            {p.publishedAt ? ` · published ${formatDateTime(p.publishedAt, tz)}` : ""}
            {st === "SCHEDULED" && p.publishAt ? ` · appears ${formatDateTime(p.publishAt, tz)}` : ""}
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-wrap gap-2">
          {a.publish && p.status !== "PUBLISHED" && (
            <InlineAction action={publishPostAction} fields={ref} variant="default">
              <Upload aria-hidden="true" /> Publish
            </InlineAction>
          )}
          {a.publish && p.status === "PUBLISHED" && (
            <ConfirmAction label="Archive" icon={<Archive aria-hidden="true" />} title="Archive this item?" description="It is taken off the website and kept here." confirmLabel="Archive" action={archivePostAction} fields={ref} />
          )}
          {a.edit && editable && (
            <ConfirmAction label="Delete" variant="destructive" icon={<Trash2 aria-hidden="true" />} title="Delete this item?" description="It is removed from this list and from the website." confirmLabel="Delete" action={deletePostAction} fields={{ ...ref, kind }} />
          )}
          {!a.publish && <p className="text-sm text-muted-foreground">Someone with publishing rights (for example the Principal) puts it on the website.</p>}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>
            <h2 className="flex items-center gap-2">
              <ImageIcon className="size-5" aria-hidden="true" /> Image
            </h2>
          </CardTitle>
          <CardDescription>Optional. Resized for the web; location and camera details are removed.</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-3">
          {p.coverFileId ? (
            // eslint-disable-next-line @next/next/no-img-element -- staff preview through the authorized file route
            <img src={`/api/v1/files/${encodeURIComponent(p.coverFileId)}`} alt="Current image" className="max-h-64 w-full rounded-lg border object-contain" />
          ) : (
            <p className="text-sm text-muted-foreground">No image.</p>
          )}
          {a.edit && editable && (
            <>
              <form method="post" encType="multipart/form-data" action={`/api/v1/cms/posts/${encodeURIComponent(p.id)}/cover`} className="grid gap-2">
                <input type="hidden" name="version" value={String(p.version)} />
                <label htmlFor="cover-file" className="text-sm font-medium">
                  JPEG, PNG or WebP, up to {DOCUMENT_MAX_LABEL}
                </label>
                <input id="cover-file" name="file" type="file" required accept=".jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp" className={FILE_INPUT} />
                <Button type="submit" variant="outline" className="justify-self-start">
                  {p.coverFileId ? "Replace image" : "Upload image"}
                </Button>
              </form>
              {p.coverFileId && <ConfirmAction label="Remove image" variant="destructive" icon={<Trash2 aria-hidden="true" />} title="Remove the image?" description="The image is removed from this item." confirmLabel="Remove" action={removePostCoverAction} fields={ref} />}
            </>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>
            <h2>{editable ? "Edit" : "Content"}</h2>
          </CardTitle>
          {!editable && <CardDescription>{p.status === "DRAFT" ? "You can view this draft." : "Changing something already published needs both editing and publishing rights."}</CardDescription>}
        </CardHeader>
        <CardContent>
          {editable && a.edit ? (
            <ActionForm action={updatePostAction} submit="Save" keep>
              <input type="hidden" name="id" value={p.id} />
              <input type="hidden" name="version" value={String(p.version)} />
              <PostFields
                kind={kind}
                d={{ title: p.title, summary: p.summary, body: p.body, publishAt: local(p.publishAt), expiresAt: local(p.expiresAt), eventStartsAt: local(p.eventStartsAt), eventEndsAt: local(p.eventEndsAt), eventLocation: p.eventLocation, isPinned: p.isPinned }}
              />
            </ActionForm>
          ) : (
            <div className="grid gap-2 text-sm">
              {p.summary && <p className="font-medium">{p.summary}</p>}
              <p className="whitespace-pre-line">{p.body || "—"}</p>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
