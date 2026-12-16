import Link from "next/link";
import { notFound } from "next/navigation";
import { requireAuth } from "@/lib/auth/context";
import { NotFoundError } from "@/lib/errors";
import { todayInTimeZone } from "@/lib/format";
import { canManageInventory, canReadInventory } from "@/modules/inventory/inventory.policy";
import { inventoryFormOptions, stockCard } from "@/modules/inventory/stock.service";
import { MOVEMENT_LABEL } from "@/modules/inventory/stock-rules";
import { getSchoolTimezone } from "@/modules/settings/settings.public";
import { SelectField, TextField } from "@/components/erp/form";
import { Badge } from "@/components/ui/badge";
import { NotPermitted } from "@/components/erp/not-permitted";
import { PageHeader } from "@/components/erp/page-header";
import { adjustAction, issueAction, receiveAction, removeItemAction, reverseAction, transferAction, updateItemAction, writeOffAction } from "../../actions";
import { ActionForm } from "@/components/erp/action-form";
import { InventoryTabs } from "../../inventory-tabs";

export const metadata = { title: "Stock card" };

/** Phase 7D-M2 — one item: on hand per location, receive / issue / transfer / count / write off, movement ledger with reversal. */
export default async function StockCardPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const ctx = await requireAuth();
  if (!canReadInventory(ctx)) return <NotPermitted />;
  const { id } = await params;
  const sp = await searchParams;
  const page = Math.min(1000, Math.max(1, Math.floor(Number(Array.isArray(sp.page) ? sp.page[0] : sp.page)) || 1));
  const card = await stockCard(ctx, id.slice(0, 64), page).catch((e) => {
    if (e instanceof NotFoundError) notFound();
    throw e;
  });
  const manage = canManageInventory(ctx);
  const opts = manage ? await inventoryFormOptions(ctx) : null;
  const today = todayInTimeZone(await getSchoolTimezone());
  const locs = (opts?.locations ?? []).map((l) => ({ value: l.id, label: l.name }));
  const held = card.byLocation.filter((l) => l.quantity > 0).map((l) => ({ value: l.locationId, label: `${l.location} (${l.quantity})` }));
  const item = card.item;
  const hidden = <input type="hidden" name="itemId" value={item.id} />;
  const date = (idp: string) => <TextField id={idp} label="Date" name="occurredOn" type="date" required defaultValue={today} max={today} />;
  return (
    <div className="mx-auto grid max-w-5xl gap-4">
      <PageHeader title={item.name} description={`${item.category} · counted in ${item.unit}${item.reorderLevel !== null ? ` · reorder at ${item.reorderLevel}` : ""}`} />
      <InventoryTabs current="stock" />
      <section aria-label="On hand" className="grid gap-1 rounded-xl border p-4 text-sm">
        <span className="font-medium">
          {card.total} {item.unit} on hand
        </span>
        {card.byLocation.length === 0 ? (
          <span className="text-muted-foreground">Nothing received yet.</span>
        ) : (
          card.byLocation.map((l) => (
            <span key={l.locationId}>
              {l.location}: {l.quantity}
              {!l.active && " (location no longer in use)"}
            </span>
          ))
        )}
      </section>

      {manage && (
        <div className="grid gap-4 md:grid-cols-2">
          <details className="rounded-xl border p-4" open>
            <summary className="min-h-11 cursor-pointer content-center font-medium">Receive</summary>
            <ActionForm action={receiveAction} submit="Receive">
              {hidden}
              <SelectField id="rc-loc" label="Into" name="locationId" options={locs} />
              <TextField id="rc-qty" label={`Quantity (${item.unit})`} name="quantity" inputMode="numeric" required maxLength={7} />
              <TextField id="rc-cost" label="Unit cost (₹, optional)" name="unitCost" inputMode="decimal" maxLength={13} hint="For information only; stock isn't valued." />
              <SelectField id="rc-vendor" label="Vendor (optional)" name="vendorId" options={[{ value: "", label: "—" }, ...(opts?.vendors ?? []).map((v) => ({ value: v.id, label: v.name }))]} />
              <TextField id="rc-ref" label="Bill / reference (optional)" name="reference" maxLength={40} />
              {date("rc-date")}
            </ActionForm>
          </details>
          {held.length > 0 && (
            <details className="rounded-xl border p-4" open>
              <summary className="min-h-11 cursor-pointer content-center font-medium">Issue</summary>
              <ActionForm action={issueAction} submit="Issue">
                {hidden}
                <SelectField id="is-loc" label="From" name="locationId" options={held} />
                <TextField id="is-qty" label={`Quantity (${item.unit})`} name="quantity" inputMode="numeric" required maxLength={7} />
                <SelectField id="is-emp" label="To staff member" name="employeeId" options={[{ value: "", label: "— (use the note below)" }, ...(opts?.staff ?? []).map((s) => ({ value: s.id, label: s.label }))]} />
                <TextField id="is-to" label="Or to (note)" name="issuedToText" maxLength={80} hint="For example: Class 7B, Science lab." />
                <TextField id="is-ref" label="Reference (optional)" name="reference" maxLength={40} />
                {date("is-date")}
              </ActionForm>
            </details>
          )}
          {held.length > 0 && locs.length > 1 && (
            <details className="rounded-xl border p-4">
              <summary className="min-h-11 cursor-pointer content-center font-medium">Transfer</summary>
              <ActionForm action={transferAction} submit="Transfer">
                {hidden}
                <SelectField id="tr-from" label="From" name="fromLocationId" options={held} />
                <SelectField id="tr-to" label="To" name="toLocationId" options={locs} />
                <TextField id="tr-qty" label={`Quantity (${item.unit})`} name="quantity" inputMode="numeric" required maxLength={7} />
                {date("tr-date")}
              </ActionForm>
            </details>
          )}
          <details className="rounded-xl border p-4">
            <summary className="min-h-11 cursor-pointer content-center font-medium">Count (adjust)</summary>
            <ActionForm action={adjustAction} submit="Record count">
              {hidden}
              <SelectField id="ad-loc" label="Location" name="locationId" options={locs} />
              <TextField id="ad-count" label={`Counted (${item.unit})`} name="counted" inputMode="numeric" required maxLength={7} />
              <TextField id="ad-reason" label="Reason" name="reason" required maxLength={300} hint="For example: annual stock check." />
              {date("ad-date")}
            </ActionForm>
          </details>
          {held.length > 0 && (
            <details className="rounded-xl border p-4">
              <summary className="min-h-11 cursor-pointer content-center font-medium">Write off</summary>
              <ActionForm action={writeOffAction} submit="Write off" variant="destructive">
                {hidden}
                <SelectField id="wo-loc" label="From" name="locationId" options={held} />
                <TextField id="wo-qty" label={`Quantity (${item.unit})`} name="quantity" inputMode="numeric" required maxLength={7} />
                <TextField id="wo-reason" label="Reason" name="reason" required maxLength={300} hint="Damaged, expired, lost…" />
                {date("wo-date")}
              </ActionForm>
            </details>
          )}
          <details className="rounded-xl border p-4">
            <summary className="min-h-11 cursor-pointer content-center font-medium">Edit item</summary>
            <ActionForm action={updateItemAction} submit="Save" variant="outline" keep>
              <input type="hidden" name="id" value={item.id} />
              <TextField id="ed-name" label="Name" name="name" required maxLength={120} defaultValue={item.name} />
              <TextField id="ed-unit" label="Unit" name="unit" required maxLength={12} defaultValue={item.unit} />
              <TextField id="ed-reorder" label="Reorder at (optional)" name="reorderLevel" inputMode="numeric" maxLength={7} defaultValue={item.reorderLevel === null ? "" : String(item.reorderLevel)} />
            </ActionForm>
            {card.total === 0 && (
              <div className="mt-3">
                <ActionForm action={removeItemAction} submit="Remove item" variant="destructive">
                  <input type="hidden" name="id" value={item.id} />
                </ActionForm>
              </div>
            )}
          </details>
        </div>
      )}

      <section aria-label="Movements" className="grid gap-2">
        <h2 className="font-medium">Movements</h2>
        {card.movements.length === 0 ? (
          <p className="text-sm text-muted-foreground">None yet.</p>
        ) : (
          <ul className="grid gap-2">
            {card.movements.map((m) => (
              <li key={m.id} className="grid gap-2 rounded-xl border p-3 text-sm">
                <span className="flex flex-wrap items-center gap-2">
                  <span className="font-medium">
                    {MOVEMENT_LABEL[m.kind]} {m.quantity > 0 ? `+${m.quantity}` : m.quantity}
                  </span>
                  <span>
                    {m.location} → {m.balanceAfter} · {m.occurredOn}
                  </span>
                  {m.reversed && <Badge variant="outline">Reversed</Badge>}
                </span>
                {(m.issuedTo || m.vendor || m.reference || m.reason || m.unitCost) && (
                  <span className="text-muted-foreground">
                    {[m.issuedTo && `to ${m.issuedTo}`, m.vendor && `from ${m.vendor}`, m.unitCost && `₹${m.unitCost} each`, m.reference && `ref ${m.reference}`, m.reason].filter(Boolean).join(" · ")}
                  </span>
                )}
                {manage && !m.reversed && !m.isReversal && (
                  <details>
                    <summary className="min-h-11 cursor-pointer content-center text-sm underline">Reverse this</summary>
                    <ActionForm action={reverseAction} submit="Reverse" variant="outline" className="grid gap-2 sm:grid-cols-[1fr_auto] sm:items-end">
                      <input type="hidden" name="movementId" value={m.id} />
                      <TextField id={`rv-${m.id}`} label="Reason" name="reason" required maxLength={300} />
                    </ActionForm>
                  </details>
                )}
              </li>
            ))}
          </ul>
        )}
        {card.pages > 1 && (
          <nav aria-label="Pages" className="flex items-center justify-between gap-2 text-sm">
            {page > 1 ? <Link href={`?page=${page - 1}`} className="inline-flex min-h-11 items-center underline">Newer</Link> : <span />}
            <span>
              Page {page} of {card.pages}
            </span>
            {page < card.pages ? <Link href={`?page=${page + 1}`} className="inline-flex min-h-11 items-center underline">Older</Link> : <span />}
          </nav>
        )}
      </section>
    </div>
  );
}
