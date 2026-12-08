import Link from "next/link";
import { notFound } from "next/navigation";
import { Download } from "lucide-react";
import { requireAuth } from "@/lib/auth/context";
import { canEditTransportSettings } from "@/modules/settings/settings.service";
import { ForbiddenError, NotFoundError } from "@/lib/errors";
import { formatDateOnly } from "@/lib/format";
import { isUploadCode, TRANSPORT_UPLOAD_MESSAGES } from "@/lib/http/upload-errors";
import { DOCUMENT_MAX_BYTES } from "@/lib/storage/upload-limits";
import { getCrew, searchCrewEmployees } from "@/modules/transport/crew.service";
import { transportExpiryContext } from "@/modules/transport/transport-dashboard.service";
import { expiryState } from "@/modules/transport/transport-rules";
import { canManageTransport } from "@/modules/transport/transport.policy";
import { PATH_ID } from "@/modules/transport/transport.schemas";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ConfirmAction } from "@/components/erp/confirm-action";
import { NotPermitted } from "@/components/erp/not-permitted";
import { PageHeader } from "@/components/erp/page-header";
import { setCrewActiveAction } from "../../actions";
import { CrewForm } from "../../crew-form";
import { CREW_ROLE_LABEL, daysText, EXPIRY_LABEL } from "../../labels";
import { TransportTabs } from "../../transport-tabs";
import { LicenceScanUploadForm } from "../../upload-forms";

export const metadata = { title: "Crew member" };

/** Phase 7A-M2 — one crew member (O8). The licence number and scan are shown in full to transport managers only. */
export default async function CrewMemberPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const ctx = await requireAuth();
  const { id } = await params;
  if (!PATH_ID.test(id)) notFound();
  let c: Awaited<ReturnType<typeof getCrew>>;
  try {
    c = await getCrew(ctx, id);
  } catch (e) {
    if (e instanceof NotFoundError) notFound();
    if (e instanceof ForbiddenError) return <NotPermitted />;
    throw e;
  }
  const manage = canManageTransport(ctx);
  const [exp, sp, eligible] = await Promise.all([transportExpiryContext(ctx), searchParams, manage ? searchCrewEmployees(ctx, "") : Promise.resolve([])]);
  const upload = typeof sp.upload === "string" && isUploadCode(sp.upload) ? sp.upload : null;
  const e = c.licenceExpiresOn ? expiryState(c.licenceExpiresOn.toISOString().slice(0, 10), exp.today, exp.alertDays) : null;
  // Keep the current staff member selectable while editing, even if they no longer qualify (the server re-checks).
  const employees = c.employeeId && !eligible.some((x) => x.id === c.employeeId) ? [{ id: c.employeeId, fullName: c.name, employeeCode: c.employeeCode ?? "" }, ...eligible] : eligible;
  const ref = { id: c.id, version: String(c.version) };

  return (
    <div className="mx-auto grid max-w-4xl gap-4">
      <p className="text-sm">
        <Link href="/erp/transport/crew" className="inline-flex min-h-11 items-center text-muted-foreground underline-offset-4 hover:underline">
          ← Transport crew
        </Link>
      </p>
      <PageHeader title={c.name} description={`${CREW_ROLE_LABEL[c.role]} · ${c.kind === "EMPLOYEE" ? `staff ${c.employeeCode}` : c.agency ? `agency: ${c.agency}` : "external"}${c.isActive ? "" : " · inactive"}`} />
      <TransportTabs current="crew" manage={canEditTransportSettings(ctx)} rollover={canManageTransport(ctx)} />

      <Card>
        <CardHeader>
          <CardTitle>
            <h2>Details</h2>
          </CardTitle>
        </CardHeader>
        <CardContent className="grid gap-4">
          <dl className="grid gap-3 sm:grid-cols-2">
            <div>
              <dt className="text-sm text-muted-foreground">Phone</dt>
              <dd>{c.phone ? <a href={`tel:${c.phone}`} className="inline-flex min-h-11 items-center underline">{c.phone}</a> : "—"}</dd>
            </div>
            <div>
              <dt className="text-sm text-muted-foreground">Driving licence</dt>
              <dd className="flex flex-wrap items-center gap-2">
                {c.licence ? <span className="font-mono">{c.licence}</span> : "—"}
                {c.licenceExpiresOn && e && (
                  <>
                    <span>until {formatDateOnly(c.licenceExpiresOn)}</span>
                    <Badge variant={e.state === "EXPIRED" ? "destructive" : e.state === "EXPIRING" ? "secondary" : "outline"}>{EXPIRY_LABEL[e.state]}</Badge>
                    {e.state !== "VALID" && <span className="text-sm text-muted-foreground">({daysText(e.daysLeft!)})</span>}
                  </>
                )}
              </dd>
            </div>
          </dl>
          <div>
            <h3 className="mb-2 text-sm font-medium">Routes</h3>
            {c.routes.length === 0 ? (
              <p className="text-sm text-muted-foreground">Not assigned to an active route.</p>
            ) : (
              <ul className="grid gap-1 text-sm">
                {c.routes.map((r) => (
                  <li key={`${r.as}:${r.id}`}>
                    {r.as} on <span className="font-medium">{r.code}</span> · {r.name} · {r.academicSession.name}
                  </li>
                ))}
              </ul>
            )}
          </div>
          {manage && (
            <div className="flex flex-wrap gap-2">
              {c.isActive ? (
                <ConfirmAction label="Deactivate" title="Deactivate this crew member?" description="They can't be assigned to routes. Refused while they are on an active route — assign someone else first." confirmLabel="Deactivate" action={setCrewActiveAction} fields={{ ...ref, isActive: "false" }} variant="destructive" />
              ) : (
                <ConfirmAction label="Make active again" title="Make this crew member active again?" description="Staff members must still be active, non-teaching employees." confirmLabel="Make active" action={setCrewActiveAction} fields={{ ...ref, isActive: "true" }} />
              )}
            </div>
          )}
        </CardContent>
      </Card>

      {manage && (
        <Card id="licence">
          <CardHeader>
            <CardTitle>
              <h2>Licence scan</h2>
            </CardTitle>
            <CardDescription>Personal data: only transport managers can open it.</CardDescription>
          </CardHeader>
          <CardContent className="grid gap-3">
            {upload && (
              <Alert variant={upload === "ok" ? "default" : "destructive"} role={upload === "ok" ? "status" : "alert"}>
                <AlertDescription>{TRANSPORT_UPLOAD_MESSAGES[upload]}</AlertDescription>
              </Alert>
            )}
            {c.hasLicenceScan ? (
              <Button asChild variant="outline" className="min-h-11 justify-self-start">
                <a href={`/api/v1/transport/crew/${encodeURIComponent(c.id)}/licence`}>
                  <Download aria-hidden="true" /> Open scan
                </a>
              </Button>
            ) : (
              <p className="text-sm text-muted-foreground">No scan uploaded.</p>
            )}
            {c.licence ? <LicenceScanUploadForm crewId={c.id} maxBytes={DOCUMENT_MAX_BYTES} replacing={c.hasLicenceScan} /> : <p className="text-sm text-muted-foreground">Enter the licence number below before adding a scan.</p>}
          </CardContent>
        </Card>
      )}

      {manage && c.isActive && (
        <Card>
          <CardHeader>
            <CardTitle>
              <h2>Edit</h2>
            </CardTitle>
          </CardHeader>
          <CardContent>
            <CrewForm
              employees={employees}
              defaults={{
                id: c.id,
                version: c.version,
                role: c.role,
                kind: c.kind,
                employeeId: c.employeeId ?? "",
                externalName: c.kind === "EXTERNAL" ? c.name : "",
                externalPhone: c.kind === "EXTERNAL" ? (c.phone ?? "") : "",
                agency: c.agency ?? "",
                licenceNo: c.licence ?? "",
                licenceExpiresOn: c.licenceExpiresOn ? c.licenceExpiresOn.toISOString().slice(0, 10) : "",
              }}
            />
          </CardContent>
        </Card>
      )}
    </div>
  );
}
