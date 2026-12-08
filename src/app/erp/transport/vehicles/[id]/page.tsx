import Link from "next/link";
import { notFound } from "next/navigation";
import { Download, Pencil } from "lucide-react";
import { requireAuth } from "@/lib/auth/context";
import { canEditTransportSettings } from "@/modules/settings/settings.service";
import { ForbiddenError, NotFoundError } from "@/lib/errors";
import { formatDateOnly } from "@/lib/format";
import { isUploadCode, TRANSPORT_UPLOAD_MESSAGES } from "@/lib/http/upload-errors";
import { DOCUMENT_MAX_BYTES, formatBytes } from "@/lib/storage/upload-limits";
import { transportExpiryContext } from "@/modules/transport/transport-dashboard.service";
import { expiryState } from "@/modules/transport/transport-rules";
import { canManageTransport } from "@/modules/transport/transport.policy";
import { PATH_ID } from "@/modules/transport/transport.schemas";
import { listVehicleDocuments } from "@/modules/transport/vehicle-documents.service";
import { getVehicle } from "@/modules/transport/vehicles.service";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ConfirmAction } from "@/components/erp/confirm-action";
import { NotPermitted } from "@/components/erp/not-permitted";
import { PageHeader } from "@/components/erp/page-header";
import { removeVehicleAction, removeVehicleDocumentAction, setVehicleStatusAction } from "../../actions";
import { daysText, DOC_TYPE_LABEL, EXPIRY_LABEL, OWNERSHIP_LABEL, VEHICLE_KIND_LABEL, VEHICLE_STATUS_LABEL } from "../../labels";
import { TransportTabs } from "../../transport-tabs";
import { VehicleDocumentUploadForm } from "../../upload-forms";

export const metadata = { title: "Vehicle" };

const iso = (d: Date) => d.toISOString().slice(0, 10);

/** Phase 7A-M2 — one vehicle: details, status, the routes it serves and its documents (O7). */
export default async function VehiclePage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const ctx = await requireAuth();
  const { id } = await params;
  if (!PATH_ID.test(id)) notFound();
  let v: Awaited<ReturnType<typeof getVehicle>>;
  try {
    v = await getVehicle(ctx, id);
  } catch (e) {
    if (e instanceof NotFoundError) notFound();
    if (e instanceof ForbiddenError) return <NotPermitted />;
    throw e;
  }
  const [docs, exp, sp] = await Promise.all([listVehicleDocuments(ctx, id), transportExpiryContext(ctx), searchParams]);
  const manage = canManageTransport(ctx);
  const upload = typeof sp.upload === "string" && isUploadCode(sp.upload) ? sp.upload : null;
  const missing = v.status === "RETIRED" ? [] : exp.mandatoryDocTypes.filter((t) => !docs.current.some((d) => d.type === t));
  const ref = { id: v.id, version: String(v.version) };
  const docTitle = (d: { type: keyof typeof DOC_TYPE_LABEL; label: string | null }) => (d.type === "OTHER" ? (d.label ?? "Other") : DOC_TYPE_LABEL[d.type]);
  const docHref = (docId: string) => `/api/v1/transport/vehicles/${encodeURIComponent(v.id)}/documents/${encodeURIComponent(docId)}`;

  return (
    <div className="mx-auto grid max-w-4xl gap-4">
      <p className="text-sm">
        <Link href="/erp/transport/vehicles" className="inline-flex min-h-11 items-center text-muted-foreground underline-offset-4 hover:underline">
          ← Vehicles
        </Link>
      </p>
      <PageHeader
        title={v.label}
        description={`${v.registrationNo} · ${VEHICLE_KIND_LABEL[v.kind]} · ${v.seatingCapacity} seats`}
        actions={
          manage && v.status !== "RETIRED" ? (
            <Button asChild variant="outline" className="min-h-11">
              <Link href={`/erp/transport/vehicles/${encodeURIComponent(v.id)}/edit`}>
                <Pencil aria-hidden="true" /> Edit
              </Link>
            </Button>
          ) : undefined
        }
      />
      <TransportTabs current="vehicles" manage={canEditTransportSettings(ctx)} rollover={canManageTransport(ctx)} />

      <Card>
        <CardHeader>
          <CardTitle>
            <h2>Details</h2>
          </CardTitle>
        </CardHeader>
        <CardContent className="grid gap-4">
          <dl className="grid gap-3 sm:grid-cols-2">
            <div>
              <dt className="text-sm text-muted-foreground">Status</dt>
              <dd>
                <Badge variant={v.status === "ACTIVE" ? "default" : "secondary"}>{VEHICLE_STATUS_LABEL[v.status]}</Badge>
              </dd>
            </div>
            <div>
              <dt className="text-sm text-muted-foreground">Ownership</dt>
              <dd>{v.ownership === "CONTRACTED" ? `Contracted — ${v.contractorName}` : OWNERSHIP_LABEL[v.ownership]}</dd>
            </div>
          </dl>
          {manage && (
            <div className="flex flex-wrap gap-2">
              {v.status === "ACTIVE" && (
                <ConfirmAction label="Mark out of service" title="Mark this vehicle out of service?" description="Use this while it is being repaired. Its routes keep their students; assign a replacement vehicle to the routes if needed." confirmLabel="Mark out of service" action={setVehicleStatusAction} fields={{ ...ref, status: "OUT_OF_SERVICE" }} />
              )}
              {v.status === "OUT_OF_SERVICE" && <ConfirmAction label="Back in service" title="Put this vehicle back in service?" description="It can be assigned to routes again." confirmLabel="Back in service" action={setVehicleStatusAction} fields={{ ...ref, status: "ACTIVE" }} />}
              {v.status !== "RETIRED" && (
                <ConfirmAction label="Retire" title="Retire this vehicle?" description="A retired vehicle can't be assigned to routes. It is refused while an active route still uses it. Its documents are kept." confirmLabel="Retire vehicle" action={setVehicleStatusAction} fields={{ ...ref, status: "RETIRED" }} variant="destructive" />
              )}
              {v.status === "RETIRED" && <ConfirmAction label="Bring back into service" title="Bring this vehicle back?" description="It becomes an active vehicle again." confirmLabel="Bring back" action={setVehicleStatusAction} fields={{ ...ref, status: "ACTIVE" }} />}
              {v.routes.length === 0 && docs.current.length === 0 && docs.history.length === 0 && (
                <ConfirmAction label="Delete" title="Delete this vehicle?" description="Only a vehicle added by mistake (no routes, no documents) can be deleted." confirmLabel="Delete vehicle" action={removeVehicleAction} fields={ref} variant="destructive" />
              )}
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>
            <h2>Routes</h2>
          </CardTitle>
          <CardDescription>Active routes this vehicle runs.</CardDescription>
        </CardHeader>
        <CardContent>
          {v.routes.length === 0 ? (
            <p className="text-sm text-muted-foreground">Not assigned to any active route.</p>
          ) : (
            <ul className="grid gap-2">
              {v.routes.map((r) => (
                <li key={r.id} className="rounded-lg border px-3 py-2 text-sm">
                  <span className="font-medium">{r.code}</span> · {r.name} · {r.academicSession.name}
                  {r.seatCap !== null ? ` · ${r.seatCap} seats` : ""}
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>

      <Card id="documents">
        <CardHeader>
          <CardTitle>
            <h2>Documents</h2>
          </CardTitle>
          <CardDescription>The current document of each type. Expired or expiring ones are flagged; routes are not stopped automatically.</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4">
          {upload && (
            <Alert variant={upload === "ok" ? "default" : "destructive"} role={upload === "ok" ? "status" : "alert"}>
              <AlertDescription>{TRANSPORT_UPLOAD_MESSAGES[upload]}</AlertDescription>
            </Alert>
          )}
          {missing.length > 0 && (
            <Alert variant="destructive">
              <AlertDescription>Missing required: {missing.map((t) => DOC_TYPE_LABEL[t]).join(", ")}.</AlertDescription>
            </Alert>
          )}
          {docs.current.length === 0 ? (
            <p className="text-sm text-muted-foreground">No documents yet.</p>
          ) : (
            <ul className="grid gap-2">
              {docs.current.map((d) => {
                const e = expiryState(d.expiresOn ? iso(d.expiresOn) : null, exp.today, exp.alertDays);
                return (
                  <li key={d.id} className="grid gap-2 rounded-lg border p-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-medium">{docTitle(d)}</span>
                      <Badge variant={e.state === "EXPIRED" ? "destructive" : e.state === "EXPIRING" ? "secondary" : "outline"}>{EXPIRY_LABEL[e.state]}</Badge>
                    </div>
                    <p className="text-sm text-muted-foreground">
                      {d.number ? `No. ${d.number} · ` : ""}Issued {formatDateOnly(d.issuedOn)}
                      {d.expiresOn ? ` · valid until ${formatDateOnly(d.expiresOn)} (${daysText(e.daysLeft!)})` : " · no expiry"}
                      {d.file ? ` · ${formatBytes(d.file.sizeBytes)}` : ""}
                    </p>
                    <div className="flex flex-wrap gap-2">
                      <Button asChild variant="outline" className="min-h-11">
                        <a href={docHref(d.id)}>
                          <Download aria-hidden="true" /> Open
                        </a>
                      </Button>
                      {manage && (
                        <ConfirmAction label="Remove" title={`Remove this ${docTitle(d)}?`} description="Use this for a wrong upload. The previous document of this type, if any, becomes current again." confirmLabel="Remove" action={removeVehicleDocumentAction} fields={{ vehicleId: v.id, documentId: d.id }} variant="destructive" />
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
          {manage && v.status !== "RETIRED" && <VehicleDocumentUploadForm vehicleId={v.id} maxBytes={DOCUMENT_MAX_BYTES} />}
          {docs.history.length > 0 && (
            <details className="rounded-lg border p-3">
              <summary className="flex min-h-11 cursor-pointer items-center text-sm font-medium">Earlier documents ({docs.history.length})</summary>
              <ul className="mt-2 grid gap-2">
                {docs.history.map((d) => (
                  <li key={d.id} className="flex flex-wrap items-center justify-between gap-2 text-sm">
                    <span>
                      {docTitle(d)} · issued {formatDateOnly(d.issuedOn)}
                      {d.expiresOn ? ` · valid until ${formatDateOnly(d.expiresOn)}` : ""}
                    </span>
                    <a href={docHref(d.id)} className="inline-flex min-h-11 items-center underline">
                      Open
                    </a>
                  </li>
                ))}
              </ul>
            </details>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
