import { notFound } from "next/navigation";
import { Archive, FileText, Trash2, Upload } from "lucide-react";
import { requireAuth } from "@/lib/auth/context";
import { utcToLocalDateTime } from "@/lib/zoned-time";
import { listDownloadsForEdit } from "@/modules/cms/cms-posts.service";
import { getSchoolTimezone } from "@/modules/settings/settings.public";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ActionForm } from "@/components/erp/action-form";
import { ConfirmAction } from "@/components/erp/confirm-action";
import { TextField } from "@/components/erp/form";
import { NotPermitted } from "@/components/erp/not-permitted";
import { archiveDownloadAction, deleteDownloadAction, publishDownloadAction, updateDownloadAction } from "../../actions";
import { websiteAccess } from "../../access";
import { BackLink } from "../../back-link";
import { DoneNotice } from "../../done-notice";
import { InlineAction } from "../../inline-action";
import { contentState, kb, STATE_LABEL } from "../../labels";

export const metadata = { title: "Website download" };

/** Phase 8B-M3 — one download: details, publish / archive, delete. (The list holds at most 200 rows; read from it.) */
export default async function EditDownloadPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const ctx = await requireAuth();
  const a = websiteAccess(ctx);
  if (!a.read) return <NotPermitted />;
  const [{ id }, sp, tz] = await Promise.all([params, searchParams, getSchoolTimezone()]);
  const d = (await listDownloadsForEdit(ctx)).find((x) => x.id === id);
  if (!d) notFound();
  const st = contentState(d.status, d.publishAt, d.expiresAt);
  const ref = { id: d.id, version: String(d.version) };
  const editable = a.edit && a.canEdit(d.status);
  const local = (x: Date | null) => (x ? utcToLocalDateTime(x, tz) : "");
  return (
    <div className="mx-auto grid max-w-3xl gap-4">
      <BackLink href="/erp/website/downloads">Downloads</BackLink>
      <DoneNotice code={sp.done} />
      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <CardTitle>
              <h1 className="text-xl">{d.title}</h1>
            </CardTitle>
            <Badge variant={st === "LIVE" ? "default" : "secondary"}>{STATE_LABEL[st]}</Badge>
          </div>
          <CardDescription>
            <a href={`/api/v1/files/${encodeURIComponent(d.fileId)}`} className="inline-flex min-h-11 items-center gap-1 underline pointer-fine:min-h-9">
              <FileText className="size-4" aria-hidden="true" /> {d.file.originalName} (PDF, {kb(d.file.sizeBytes)})
            </a>
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-wrap gap-2">
          {a.publish && d.status !== "PUBLISHED" && (
            <InlineAction action={publishDownloadAction} fields={ref} variant="default">
              <Upload aria-hidden="true" /> Publish
            </InlineAction>
          )}
          {a.publish && d.status === "PUBLISHED" && <ConfirmAction label="Archive" icon={<Archive aria-hidden="true" />} title="Archive this download?" description="It is taken off the website and its file can no longer be opened there." confirmLabel="Archive" action={archiveDownloadAction} fields={ref} />}
          {editable && <ConfirmAction label="Delete" variant="destructive" icon={<Trash2 aria-hidden="true" />} title="Delete this download?" description="It is removed from the list and the website, with its file." confirmLabel="Delete" action={deleteDownloadAction} fields={ref} />}
        </CardContent>
      </Card>
      {editable && (
        <Card>
          <CardHeader>
            <CardTitle>
              <h2>Details</h2>
            </CardTitle>
            <CardDescription>To change the file, add a new download and delete this one.</CardDescription>
          </CardHeader>
          <CardContent>
            <ActionForm action={updateDownloadAction} submit="Save" keep>
              <input type="hidden" name="id" value={d.id} />
              <input type="hidden" name="version" value={String(d.version)} />
              <TextField label="Title" name="title" defaultValue={d.title} maxLength={150} required />
              <TextField label="Description (optional)" name="description" defaultValue={d.description ?? ""} maxLength={300} />
              <TextField label="Category (optional)" name="category" defaultValue={d.category ?? ""} maxLength={60} />
              <div className="grid gap-3 sm:grid-cols-2">
                <TextField label="Show from (optional)" name="publishAt" type="datetime-local" defaultValue={local(d.publishAt)} />
                <TextField label="Show until (optional)" name="expiresAt" type="datetime-local" defaultValue={local(d.expiresAt)} />
              </div>
            </ActionForm>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
