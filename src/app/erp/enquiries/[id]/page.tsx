import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft, Mail, Phone } from "lucide-react";
import { requireAuth } from "@/lib/auth/context";
import { NotFoundError } from "@/lib/errors";
import { formatDateTime } from "@/lib/format";
import { canMoveTo, STATUS_LABEL, type EnquiryStatus } from "@/modules/enquiries/enquiries.rules";
import { enquiryAccess, getEnquiry, listEnquiryAssignees } from "@/modules/enquiries/enquiries.service";
import { getSchoolTimezone } from "@/modules/settings/settings.public";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { ActionForm } from "@/components/erp/action-form";
import { SelectField } from "@/components/erp/form";
import { NotPermitted } from "@/components/erp/not-permitted";
import { PageHeader } from "@/components/erp/page-header";
import { assignEnquiryAction, saveEnquiryNoteAction, setEnquiryStatusAction } from "../actions";
import { enquiryDoneMessage } from "../done";
import { StatusBadge } from "../status-badge";

export const metadata = { title: "Admission enquiry" };

const ACTION_LABEL: Record<EnquiryStatus, string> = { NEW: "Mark as new", CONTACTED: "Mark as contacted", CLOSED: "Close" };
const NEXT: EnquiryStatus[] = ["CONTACTED", "CLOSED"];

/** Phase 8C-M3 — one enquiry: contact details, message, status, assignment and the internal follow-up note. */
export default async function EnquiryPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const ctx = await requireAuth();
  const access = enquiryAccess(ctx);
  if (!access.read) return <NotPermitted />;
  const { id } = await params;
  const done = enquiryDoneMessage((await searchParams).done);
  let e: Awaited<ReturnType<typeof getEnquiry>>;
  try {
    e = await getEnquiry(ctx, id);
  } catch (err) {
    if (err instanceof NotFoundError) notFound();
    throw err;
  }
  const [tz, assignees] = await Promise.all([getSchoolTimezone(), access.manage ? listEnquiryAssignees(ctx) : Promise.resolve([])]);
  const moves = (e.status === "CLOSED" ? (["CONTACTED"] as EnquiryStatus[]) : NEXT).filter((s) => canMoveTo(e.status, s));
  const ref = { id: e.id, version: String(e.version) };

  return (
    <div className="grid gap-4">
      <Link href="/erp/enquiries" className="inline-flex min-h-11 w-fit items-center gap-2 text-sm font-medium text-muted-foreground hover:text-foreground">
        <ArrowLeft aria-hidden="true" className="size-4" /> Admission enquiries
      </Link>
      <PageHeader title={`Enquiry for ${e.childName}`} description={`Received ${formatDateTime(e.createdAt, tz)}`} actions={<StatusBadge status={e.status} />} />
      {done && (
        <Alert>
          <AlertDescription role="status">{done}</AlertDescription>
        </Alert>
      )}

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Enquiry</CardTitle>
          </CardHeader>
          <CardContent>
            <dl className="grid gap-3 text-sm">
              <div>
                <dt className="text-muted-foreground">Parent or guardian</dt>
                <dd className="font-medium break-words">{e.guardianName}</dd>
              </div>
              <div>
                <dt className="text-muted-foreground">Phone</dt>
                <dd>
                  <a href={`tel:${e.phone.replace(/[^0-9+]/g, "")}`} className="inline-flex min-h-11 items-center gap-2 font-medium text-primary underline-offset-4 hover:underline">
                    <Phone aria-hidden="true" className="size-4" /> {e.phone}
                  </a>
                </dd>
              </div>
              {e.email && (
                <div>
                  <dt className="text-muted-foreground">Email</dt>
                  <dd>
                    <a href={`mailto:${e.email}`} className="inline-flex min-h-11 items-center gap-2 font-medium break-all text-primary underline-offset-4 hover:underline">
                      <Mail aria-hidden="true" className="size-4 shrink-0" /> {e.email}
                    </a>
                  </dd>
                </div>
              )}
              <div>
                <dt className="text-muted-foreground">Child</dt>
                <dd className="font-medium break-words">{e.childName}</dd>
              </div>
              <div>
                <dt className="text-muted-foreground">Class sought</dt>
                <dd className="break-words">{e.classSought}</dd>
              </div>
              <div>
                <dt className="text-muted-foreground">Message</dt>
                <dd className="whitespace-pre-line break-words">{e.message ?? <span className="text-muted-foreground">No message.</span>}</dd>
              </div>
            </dl>
          </CardContent>
        </Card>

        <div className="grid content-start gap-4">
          <Card>
            <CardHeader>
              <CardTitle>Follow-up</CardTitle>
            </CardHeader>
            <CardContent className="grid gap-4 text-sm">
              <dl className="grid gap-3">
                <div>
                  <dt className="text-muted-foreground">Status</dt>
                  <dd>
                    {STATUS_LABEL[e.status]}
                    {e.closedAt && <span className="text-muted-foreground"> · closed {formatDateTime(e.closedAt, tz)}</span>}
                  </dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">Assigned to</dt>
                  <dd>
                    {e.assignee ?? <span className="text-muted-foreground">Unassigned</span>}
                    {e.handledAt && e.assignee && <span className="text-muted-foreground"> · since {formatDateTime(e.handledAt, tz)}</span>}
                  </dd>
                </div>
              </dl>
              {access.manage ? (
                <>
                  <div className="flex flex-wrap gap-2">
                    {moves.map((s) => (
                      <ActionForm key={s} action={setEnquiryStatusAction} submit={ACTION_LABEL[s]} variant={s === "CLOSED" ? "outline" : "default"} className="grid gap-2">
                        <input type="hidden" name="id" value={ref.id} />
                        <input type="hidden" name="version" value={ref.version} />
                        <input type="hidden" name="status" value={s} />
                      </ActionForm>
                    ))}
                  </div>
                  <ActionForm action={assignEnquiryAction} submit="Save assignment" keep>
                    <input type="hidden" name="id" value={ref.id} />
                    <input type="hidden" name="version" value={ref.version} />
                    <SelectField
                      label="Assigned to"
                      name="assigneeId"
                      defaultValue={e.handledById ?? ""}
                      options={[{ value: "", label: "Unassigned" }, ...assignees.map((a) => ({ value: a.id, label: a.id === ctx.userId ? `${a.displayName} (me)` : a.displayName }))]}
                    />
                  </ActionForm>
                </>
              ) : (
                <p className="text-muted-foreground">You can view enquiries; changes need the &ldquo;Update admission enquiries&rdquo; permission.</p>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Internal note</CardTitle>
            </CardHeader>
            <CardContent className="text-sm">
              {access.manage ? (
                <ActionForm action={saveEnquiryNoteAction} submit="Save note" keep>
                  <input type="hidden" name="id" value={ref.id} />
                  <input type="hidden" name="version" value={ref.version} />
                  <div className="grid gap-1.5">
                    <Label htmlFor="note">Note (staff only, never shown to the family)</Label>
                    <textarea id="note" name="note" defaultValue={e.note ?? ""} maxLength={1000} rows={5} className="min-h-28 w-full rounded-lg border border-input bg-background px-3 py-2 text-base sm:text-sm" />
                  </div>
                </ActionForm>
              ) : (
                <p className="whitespace-pre-line break-words">{e.note ?? <span className="text-muted-foreground">No note.</span>}</p>
              )}
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  );
}
