import { notFound } from "next/navigation";
import { requireAuth } from "@/lib/auth/context";
import { NotFoundError } from "@/lib/errors";
import { formatDate, todayInTimeZone } from "@/lib/format";
import { getAsset } from "@/modules/inventory/assets.service";
import { canReadInventory } from "@/modules/inventory/inventory.policy";
import { ASSET_STATUS_LABEL } from "@/modules/inventory/stock-rules";
import { inventoryFormOptions } from "@/modules/inventory/stock.service";
import { getSchoolTimezone } from "@/modules/settings/settings.public";
import { SelectField, TextField } from "@/components/erp/form";
import { Badge } from "@/components/ui/badge";
import { NotPermitted } from "@/components/erp/not-permitted";
import { PageHeader } from "@/components/erp/page-header";
import { assetStatusAction, closeMaintenanceAction, decideDisposalAction, moveAssetAction, openMaintenanceAction, proposeDisposalAction } from "../../actions";
import { ActionForm } from "@/components/erp/action-form";
import { InventoryTabs } from "../../inventory-tabs";

export const metadata = { title: "Asset" };

const EVENT = { CREATED: "Registered", MOVED: "Moved", CUSTODIAN: "Custodian changed", STATUS: "Status changed" } as const;
const DISPOSAL = { PROPOSED: "Awaiting decision", APPROVED: "Approved", REJECTED: "Rejected" } as const;

/** Phase 7D-M3 — one asset: details, move / custodian, status, maintenance, disposal (propose / decide). */
export default async function AssetPage({ params }: { params: Promise<{ id: string }> }) {
  const ctx = await requireAuth();
  if (!canReadInventory(ctx)) return <NotPermitted />;
  const { id } = await params;
  const a = await getAsset(ctx, id.slice(0, 64)).catch((e) => {
    if (e instanceof NotFoundError) notFound();
    throw e;
  });
  const opts = a.canManage ? await inventoryFormOptions(ctx) : null;
  const today = todayInTimeZone(await getSchoolTimezone());
  const ref = (
    <>
      <input type="hidden" name="id" value={a.id} />
      <input type="hidden" name="version" value={a.version} />
    </>
  );
  const facts: [string, string | null][] = [
    ["Category", a.category],
    ["Location", a.location],
    ["Custodian", a.custodian],
    ["Make / model", a.makeModel],
    ["Serial number", a.serialNo],
    ["Purchased", a.purchasedOn ? `${a.purchasedOn}${a.purchaseCost ? ` · ₹${a.purchaseCost}` : ""}${a.vendor ? ` · ${a.vendor}` : ""}` : null],
    ["Warranty until", a.warrantyUntil],
  ];
  return (
    <div className="mx-auto grid max-w-4xl gap-4">
      <PageHeader title={`${a.assetTag} — ${a.name}`} />
      <InventoryTabs current="assets" />
      <section className="grid gap-1 rounded-xl border p-4 text-sm" aria-label="Details">
        <Badge variant={a.status === "DISPOSED" || a.status === "LOST" ? "destructive" : "secondary"} className="w-fit">
          {ASSET_STATUS_LABEL[a.status]}
        </Badge>
        {facts
          .filter(([, v]) => v)
          .map(([k, v]) => (
            <span key={k}>
              <span className="text-muted-foreground">{k}:</span> {v}
            </span>
          ))}
      </section>

      {a.canManage && opts && (
        <div className="grid gap-4 md:grid-cols-2">
          <details className="rounded-xl border p-4" open>
            <summary className="min-h-11 cursor-pointer content-center font-medium">Move / hand over</summary>
            <ActionForm action={moveAssetAction} submit="Save" keep>
              {ref}
              <SelectField id="mv-loc" label="Location" name="locationId" defaultValue={a.locationId} options={opts.locations.map((l) => ({ value: l.id, label: l.name }))} />
              <SelectField id="mv-cust" label="Custodian" name="custodianEmployeeId" defaultValue={a.custodianEmployeeId ?? ""} options={[{ value: "", label: "— none" }, ...opts.staff.map((s) => ({ value: s.id, label: s.label }))]} />
              <TextField id="mv-date" label="Date" name="occurredOn" type="date" required defaultValue={today} max={today} />
              <TextField id="mv-note" label="Note (optional)" name="note" maxLength={200} />
            </ActionForm>
          </details>
          <details className="rounded-xl border p-4">
            <summary className="min-h-11 cursor-pointer content-center font-medium">Change status</summary>
            <ActionForm action={assetStatusAction} submit="Change status" keep>
              {ref}
              <SelectField
                id="st-status"
                label="Status"
                name="status"
                options={(["IN_STORE", "IN_USE", "UNDER_REPAIR", "LOST"] as const).filter((s) => s !== a.status).map((s) => ({ value: s, label: ASSET_STATUS_LABEL[s] }))}
              />
              <TextField id="st-date" label="Date" name="occurredOn" type="date" required defaultValue={today} max={today} />
              <TextField id="st-note" label="Note (optional)" name="note" maxLength={200} />
            </ActionForm>
          </details>
          <details className="rounded-xl border p-4">
            <summary className="min-h-11 cursor-pointer content-center font-medium">Record maintenance</summary>
            <ActionForm action={openMaintenanceAction} submit="Record">
              <input type="hidden" name="assetId" value={a.id} />
              <SelectField id="mo-kind" label="Kind" name="kind" options={[{ value: "REPAIR", label: "Repair" }, { value: "SERVICE", label: "Service" }, { value: "AMC", label: "AMC visit" }, { value: "INSPECTION", label: "Inspection" }]} />
              <TextField id="mo-desc" label="What was done / is needed" name="description" required maxLength={500} />
              <TextField id="mo-date" label="Opened on" name="openedOn" type="date" required defaultValue={today} max={today} />
              <SelectField id="mo-vendor" label="Vendor (optional)" name="vendorId" options={[{ value: "", label: "—" }, ...opts.vendors.map((v) => ({ value: v.id, label: v.name }))]} />
              <TextField id="mo-cost" label="Cost (₹, optional)" name="cost" inputMode="decimal" maxLength={13} />
              <TextField id="mo-next" label="Next due (optional)" name="nextDueOn" type="date" hint="A reminder goes out a week before." />
            </ActionForm>
          </details>
          {a.canPropose && (
            <details className="rounded-xl border p-4">
              <summary className="min-h-11 cursor-pointer content-center font-medium">Propose disposal</summary>
              <ActionForm action={proposeDisposalAction} submit="Propose" variant="destructive">
                <input type="hidden" name="assetId" value={a.id} />
                <SelectField id="dp-method" label="How" name="method" options={[{ value: "SCRAPPED", label: "Scrapped" }, { value: "SOLD", label: "Sold" }, { value: "DONATED", label: "Donated" }, { value: "LOST", label: "Lost" }, { value: "RETURNED", label: "Returned to vendor" }]} />
                <TextField id="dp-reason" label="Reason" name="reason" required maxLength={300} />
                <TextField id="dp-amount" label="Amount recovered (₹, optional)" name="amountRecovered" inputMode="decimal" maxLength={13} />
                <p className="text-xs text-muted-foreground">The principal approves or rejects it; you can&apos;t decide your own proposal.</p>
              </ActionForm>
            </details>
          )}
        </div>
      )}

      {a.disposals.length > 0 && (
        <section className="grid gap-2" aria-label="Disposals">
          <h2 className="font-medium">Disposal</h2>
          {a.disposals.map((p) => (
            <div key={p.id} className="grid gap-2 rounded-xl border p-3 text-sm">
              <span>
                <Badge variant={p.status === "APPROVED" ? "destructive" : "secondary"}>{DISPOSAL[p.status]}</Badge> {p.method.toLowerCase()} — {p.reason}
                {p.amountRecovered ? ` · ₹${p.amountRecovered} recovered` : ""} · proposed {formatDate(p.proposedAt)}
                {p.proposedByMe ? " by you" : ""}
                {p.decisionNote ? ` · ${p.decisionNote}` : ""}
              </span>
              {p.canDecide && (
                <ActionForm action={decideDisposalAction} submit="Decide" keep className="grid gap-2 sm:grid-cols-[12rem_1fr_auto] sm:items-end">
                  <input type="hidden" name="id" value={p.id} />
                  <input type="hidden" name="version" value={p.version} />
                  <SelectField id={`dd-${p.id}`} label="Decision" name="decision" options={[{ value: "APPROVE", label: "Approve" }, { value: "REJECT", label: "Reject" }]} />
                  <TextField id={`dn-${p.id}`} label="Note (optional)" name="note" maxLength={300} />
                </ActionForm>
              )}
            </div>
          ))}
        </section>
      )}

      <section className="grid gap-2" aria-label="Maintenance">
        <h2 className="font-medium">Maintenance</h2>
        {a.maintenance.length === 0 ? (
          <p className="text-sm text-muted-foreground">None recorded.</p>
        ) : (
          a.maintenance.map((m) => (
            <div key={m.id} className="grid gap-2 rounded-xl border p-3 text-sm">
              <span>
                <span className="font-medium">{m.kind.toLowerCase()}</span> · {m.openedOn}
                {m.closedOn ? ` → ${m.closedOn}` : " (open)"} · {m.description}
                {m.cost ? ` · ₹${m.cost}` : ""}
                {m.vendor ? ` · ${m.vendor}` : ""}
                {m.nextDueOn ? ` · next due ${m.nextDueOn}` : ""}
              </span>
              {a.canManage && m.status === "OPEN" && (
                <ActionForm action={closeMaintenanceAction} submit="Close" variant="outline" className="grid gap-2 sm:grid-cols-3 sm:items-end">
                  <input type="hidden" name="id" value={m.id} />
                  <input type="hidden" name="version" value={m.version} />
                  <TextField id={`mc-d-${m.id}`} label="Closed on" name="closedOn" type="date" required defaultValue={today} max={today} />
                  <TextField id={`mc-c-${m.id}`} label="Final cost (₹, optional)" name="cost" inputMode="decimal" maxLength={13} />
                  <TextField id={`mc-n-${m.id}`} label="Next due (optional)" name="nextDueOn" type="date" />
                </ActionForm>
              )}
            </div>
          ))
        )}
      </section>

      <section className="grid gap-2" aria-label="History">
        <h2 className="font-medium">History</h2>
        <ul className="grid gap-1 text-sm">
          {a.events.map((e) => (
            <li key={e.id}>
              {e.occurredOn} · {EVENT[e.kind]}
              {e.fromLocation || e.toLocation ? ` · ${e.fromLocation ?? "—"} → ${e.toLocation ?? "—"}` : ""}
              {e.fromCustodian || e.toCustodian ? ` · ${e.fromCustodian ?? "none"} → ${e.toCustodian ?? "none"}` : ""}
              {e.fromStatus || e.toStatus ? ` · ${e.fromStatus ? ASSET_STATUS_LABEL[e.fromStatus] : "—"} → ${e.toStatus ? ASSET_STATUS_LABEL[e.toStatus] : "—"}` : ""}
              {e.note ? ` · ${e.note}` : ""}
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
