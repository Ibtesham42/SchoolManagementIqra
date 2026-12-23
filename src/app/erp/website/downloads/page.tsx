import { DOCUMENT_MAX_LABEL } from "@/lib/storage/upload-limits";
import Link from "next/link";
import { FileText } from "lucide-react";
import { requireAuth } from "@/lib/auth/context";
import { CMS_UPLOAD_MESSAGES, isUploadCode } from "@/lib/http/upload-errors";
import { listDownloadsForEdit } from "@/modules/cms/cms-posts.service";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { TextField } from "@/components/erp/form";
import { NotPermitted } from "@/components/erp/not-permitted";
import { PageHeader } from "@/components/erp/page-header";
import { websiteAccess } from "../access";
import { BackLink } from "../back-link";
import { FILE_INPUT } from "../fields";
import { contentState, kb, STATE_LABEL } from "../labels";

export const metadata = { title: "Website downloads" };

/** Phase 8B-M3 — PDFs for visitors. A new download is a draft; its PDF is not public until it is published. */
export default async function WebsiteDownloadsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const ctx = await requireAuth();
  const a = websiteAccess(ctx);
  if (!a.read) return <NotPermitted />;
  const [rows, sp] = await Promise.all([listDownloadsForEdit(ctx), searchParams]);
  const upload = isUploadCode(sp.upload) ? sp.upload : null;
  const now = new Date();
  return (
    <div className="grid gap-4">
      <BackLink href="/erp/website">Website</BackLink>
      <PageHeader title="Downloads" description="PDF files for visitors. A file can't be opened from the website until its download is published." />
      {upload && (
        <Alert variant={upload === "ok" ? "default" : "destructive"}>
          <AlertDescription role={upload === "ok" ? "status" : "alert"}>{upload === "ok" ? "Download saved as a draft." : CMS_UPLOAD_MESSAGES[upload]}</AlertDescription>
        </Alert>
      )}
      <Card>
        <CardContent>
          {rows.length === 0 ? (
            <p className="text-sm text-muted-foreground">No downloads yet.</p>
          ) : (
            <ul className="divide-y">
              {rows.map((d) => {
                const st = contentState(d.status, d.publishAt, d.expiresAt, now);
                return (
                  <li key={d.id} className="flex flex-wrap items-center justify-between gap-2 py-3">
                    <div className="grid gap-0.5">
                      <Link href={`/erp/website/downloads/${encodeURIComponent(d.id)}`} className="inline-flex min-h-11 items-center gap-2 font-medium underline pointer-fine:min-h-9">
                        <FileText className="size-4" aria-hidden="true" /> {d.title}
                      </Link>
                      <span className="text-xs text-muted-foreground">
                        {d.category ? `${d.category} · ` : ""}PDF, {kb(d.file.sizeBytes)}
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
      {a.edit && (
        <Card>
          <CardHeader>
            <CardTitle>
              <h2>Add a download</h2>
            </CardTitle>
            <CardDescription>Saved as a draft.</CardDescription>
          </CardHeader>
          <CardContent>
            <form method="post" encType="multipart/form-data" action="/api/v1/cms/downloads" className="grid gap-3">
              <TextField label="Title" name="title" maxLength={150} required />
              <TextField label="Description (optional)" name="description" maxLength={300} />
              <TextField label="Category (optional)" name="category" maxLength={60} hint="For example: Forms, Fee lists, Prospectus." />
              <div className="grid gap-3 sm:grid-cols-2">
                <TextField label="Show from (optional)" name="publishAt" type="datetime-local" />
                <TextField label="Show until (optional)" name="expiresAt" type="datetime-local" />
              </div>
              <label htmlFor="download-file" className="text-sm font-medium">
                PDF, up to {DOCUMENT_MAX_LABEL}
              </label>
              <input id="download-file" name="file" type="file" required accept=".pdf,application/pdf" className={FILE_INPUT} />
              <Button type="submit" className="justify-self-start">
                Upload
              </Button>
            </form>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
