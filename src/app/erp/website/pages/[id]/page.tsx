import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowDown, ArrowUp, Eye, EyeOff, Pencil, Trash2, Upload, Undo2 } from "lucide-react";
import { requireAuth } from "@/lib/auth/context";
import { NotFoundError } from "@/lib/errors";
import { formatDateTime } from "@/lib/format";
import { getPageForEdit } from "@/modules/cms/cms.service";
import { SECTION_LABELS, SECTION_TYPES } from "@/modules/cms/sections";
import { getSchoolTimezone } from "@/modules/settings/settings.public";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ActionForm } from "@/components/erp/action-form";
import { ConfirmAction } from "@/components/erp/confirm-action";
import { SelectField, TextField } from "@/components/erp/form";
import { NotPermitted } from "@/components/erp/not-permitted";
import { deleteSectionAction, moveSectionAction, publishPageAction, unpublishPageAction, updatePageMetaAction } from "../../actions";
import { websiteAccess } from "../../access";
import { BackLink } from "../../back-link";
import { DoneNotice } from "../../done-notice";
import { TextArea } from "../../fields";
import { InlineAction } from "../../inline-action";

export const metadata = { title: "Edit page" };

/** A one-line preview of a section's content for the list (headings / first words; never HTML). */
function preview(content: unknown): string {
  if (!content || typeof content !== "object") return "";
  const c = content as Record<string, unknown>;
  const first = [c.heading, c.body, c.text].find((x) => typeof x === "string" && x.trim()) as string | undefined;
  return first ? (first.length > 90 ? `${first.slice(0, 90)}…` : first) : "";
}

/** Phase 8B-M3 — one page: details, sections (add, edit, hide, reorder with up/down buttons, remove), publish. */
export default async function EditWebsitePage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const ctx = await requireAuth();
  const a = websiteAccess(ctx);
  if (!a.read) return <NotPermitted />;
  const [{ id }, sp, tz] = await Promise.all([params, searchParams, getSchoolTimezone()]);
  const page = await getPageForEdit(ctx, id).catch((e: unknown) => {
    if (e instanceof NotFoundError) notFound();
    throw e;
  });
  const ref = { id: page.id, version: String(page.version) };
  const sectionRef = (sectionId: string) => ({ pageId: page.id, version: String(page.version), sectionId });
  const live = !!page.published;
  const base = `/erp/website/pages/${encodeURIComponent(page.id)}`;

  return (
    <div className="mx-auto grid max-w-3xl gap-4">
      <BackLink href="/erp/website/pages">All pages</BackLink>
      <DoneNotice code={sp.done} />
      {sp.saved === "section" && (
        <Alert>
          <AlertDescription role="status">Section saved in the draft. Publish the page to show the change on the website.</AlertDescription>
        </Alert>
      )}
      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <CardTitle>
              <h1 className="text-xl">{page.title}</h1>
            </CardTitle>
            <Badge variant={live ? "default" : "secondary"}>{live ? "On the website" : "Not published"}</Badge>
          </div>
          <CardDescription>
            Address /{page.slug === "home" ? "" : page.slug}
            {page.publishedAt ? ` · last published ${formatDateTime(page.publishedAt, tz)}` : ""}
            {page.hasUnpublishedChanges ? " · the draft has changes that are not on the website yet" : ""}
          </CardDescription>
        </CardHeader>
        {a.publish && (
          <CardContent className="flex flex-wrap gap-2">
            {page.hasUnpublishedChanges && (
              <InlineAction action={publishPageAction} fields={ref} variant="default">
                <Upload aria-hidden="true" /> {live ? "Publish changes" : "Publish page"}
              </InlineAction>
            )}
            {live && (
              <ConfirmAction label="Take off the website" icon={<Undo2 aria-hidden="true" />} title="Take this page off the website?" description="Visitors will no longer see it. The draft is kept and can be published again." confirmLabel="Take off" action={unpublishPageAction} fields={ref} />
            )}
          </CardContent>
        )}
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>
            <h2>Sections</h2>
          </CardTitle>
          <CardDescription>Shown top to bottom. Hidden sections stay in the draft but are never published.</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-3">
          {page.sections.length === 0 ? (
            <p className="text-sm text-muted-foreground">No sections yet.</p>
          ) : (
            <ol className="grid gap-2">
              {page.sections.map((s, i) => (
                <li key={s.id} className="grid gap-2 rounded-lg border p-3 sm:grid-cols-[1fr_auto] sm:items-center">
                  <div className="grid gap-0.5">
                    <span className="flex flex-wrap items-center gap-2 font-medium">
                      {i + 1}. {SECTION_LABELS[s.type as keyof typeof SECTION_LABELS] ?? s.type}
                      {!s.isVisible && (
                        <Badge variant="outline">
                          <EyeOff aria-hidden="true" /> Hidden
                        </Badge>
                      )}
                    </span>
                    <span className="text-sm text-muted-foreground">{preview(s.content) || "—"}</span>
                  </div>
                  {a.edit && (
                    <div className="flex flex-wrap items-center gap-1">
                      <Button asChild variant="outline">
                        <Link href={`${base}/sections/${encodeURIComponent(s.id)}`}>
                          {s.isVisible ? <Pencil aria-hidden="true" /> : <Eye aria-hidden="true" />} Edit
                        </Link>
                      </Button>
                      {i > 0 && (
                        <InlineAction action={moveSectionAction} fields={{ ...sectionRef(s.id), direction: "up" }} size="icon" label={`Move section ${i + 1} up`}>
                          <ArrowUp aria-hidden="true" />
                        </InlineAction>
                      )}
                      {i < page.sections.length - 1 && (
                        <InlineAction action={moveSectionAction} fields={{ ...sectionRef(s.id), direction: "down" }} size="icon" label={`Move section ${i + 1} down`}>
                          <ArrowDown aria-hidden="true" />
                        </InlineAction>
                      )}
                      <ConfirmAction label="Remove" variant="destructive" icon={<Trash2 aria-hidden="true" />} title="Remove this section?" description="It is removed from the draft. The website keeps showing the last published version until the page is published again." confirmLabel="Remove" action={deleteSectionAction} fields={sectionRef(s.id)} />
                    </div>
                  )}
                </li>
              ))}
            </ol>
          )}
          {a.edit && (
            <form method="get" action={`${base}/add`} className="grid gap-2 rounded-lg border border-dashed p-3 sm:grid-cols-[1fr_auto] sm:items-end">
              <SelectField label="Add a section" name="type" options={SECTION_TYPES.map((t) => ({ value: t, label: SECTION_LABELS[t] }))} />
              <Button type="submit" variant="outline">
                Continue
              </Button>
            </form>
          )}
        </CardContent>
      </Card>

      {a.edit && (
        <Card>
          <CardHeader>
            <CardTitle>
              <h2>Page details</h2>
            </CardTitle>
            <CardDescription>The title and the short description shown in search results.</CardDescription>
          </CardHeader>
          <CardContent>
            <ActionForm action={updatePageMetaAction} submit="Save details" keep>
              <input type="hidden" name="id" value={page.id} />
              <input type="hidden" name="version" value={String(page.version)} />
              <TextField label="Title" name="title" defaultValue={page.title} maxLength={150} required />
              <TextArea label="Description (optional)" name="description" defaultValue={page.description ?? ""} rows={3} maxLength={300} />
            </ActionForm>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
