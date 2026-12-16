import { requireAuth } from "@/lib/auth/context";
import { getAssetTagFormat } from "@/modules/inventory/assets.service";
import { canManageInventory, canReadInventory } from "@/modules/inventory/inventory.policy";
import { listMasters } from "@/modules/inventory/setup.service";
import { SelectField, TextField } from "@/components/erp/form";
import { NotPermitted } from "@/components/erp/not-permitted";
import { PageHeader } from "@/components/erp/page-header";
import { assetTagFormatAction, createCategoryAction, createLocationAction, createVendorAction, toggleMasterAction } from "../actions";
import { ActionForm } from "@/components/erp/action-form";
import { InventoryTabs } from "../inventory-tabs";

export const metadata = { title: "Inventory setup" };

function Toggle({ kind, id, active }: { kind: "category" | "location" | "vendor"; id: string; active: boolean }) {
  return (
    <ActionForm action={toggleMasterAction} submit={active ? "Deactivate" : "Reactivate"} variant="outline" className="flex flex-wrap items-center gap-2">
      <input type="hidden" name="kind" value={kind} />
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="active" value={active ? "off" : "on"} />
    </ActionForm>
  );
}

/** Phase 7D-M2 / M3 — categories, locations, vendors and the asset tag format. */
export default async function InventorySetupPage() {
  const ctx = await requireAuth();
  if (!canReadInventory(ctx)) return <NotPermitted />;
  const [m, tag] = await Promise.all([listMasters(ctx), getAssetTagFormat(ctx)]);
  const manage = canManageInventory(ctx);
  const list = (rows: { id: string; name: string; isActive: boolean; extra?: string }[], kind: "category" | "location" | "vendor") =>
    rows.length === 0 ? (
      <p className="text-sm text-muted-foreground">None yet.</p>
    ) : (
      <ul className="grid gap-2">
        {rows.map((r) => (
          <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2 text-sm">
            <span className={r.isActive ? "" : "text-muted-foreground line-through"}>
              {r.name}
              {r.extra ? <span className="text-muted-foreground"> · {r.extra}</span> : null}
            </span>
            {manage && <Toggle kind={kind} id={r.id} active={r.isActive} />}
          </li>
        ))}
      </ul>
    );
  return (
    <div className="mx-auto grid max-w-4xl gap-4">
      <PageHeader title="Inventory setup" description="Masters are never deleted (history points at them); deactivate what's no longer used." />
      <InventoryTabs current="setup" manage={manage} />
      <section className="grid gap-3 rounded-xl border p-4" aria-label="Categories">
        <h2 className="font-medium">Categories</h2>
        {list(m.categories.map((c) => ({ ...c, extra: c.kind === "ASSET" ? "assets" : "consumables" })), "category")}
        {manage && (
          <ActionForm action={createCategoryAction} submit="Add category" className="grid gap-3 sm:grid-cols-[1fr_12rem_auto] sm:items-end">
            <TextField id="cat-name" label="Name" name="name" required maxLength={80} />
            <SelectField id="cat-kind" label="Holds" name="kind" options={[{ value: "CONSUMABLE", label: "Consumables" }, { value: "ASSET", label: "Assets" }]} />
          </ActionForm>
        )}
      </section>
      <section className="grid gap-3 rounded-xl border p-4" aria-label="Locations">
        <h2 className="font-medium">Locations</h2>
        {list(m.locations.map((l) => ({ ...l, extra: l.kind.toLowerCase() })), "location")}
        {manage && (
          <ActionForm action={createLocationAction} submit="Add location" className="grid gap-3 sm:grid-cols-[1fr_12rem_auto] sm:items-end">
            <TextField id="loc-name" label="Name" name="name" required maxLength={80} />
            <SelectField id="loc-kind" label="Kind" name="kind" options={["STORE", "ROOM", "LAB", "OFFICE", "OTHER"].map((k) => ({ value: k, label: k.charAt(0) + k.slice(1).toLowerCase() }))} />
          </ActionForm>
        )}
      </section>
      <section className="grid gap-3 rounded-xl border p-4" aria-label="Vendors">
        <h2 className="font-medium">Vendors</h2>
        {list(m.vendors.map((v) => ({ ...v, extra: [v.phone, v.gstin].filter(Boolean).join(" · ") || undefined })), "vendor")}
        {manage && (
          <ActionForm action={createVendorAction} submit="Add vendor" className="grid gap-3 sm:grid-cols-3 sm:items-end">
            <TextField id="ven-name" label="Name" name="name" required maxLength={120} />
            <TextField id="ven-phone" label="Phone (optional)" name="phone" inputMode="tel" maxLength={15} />
            <TextField id="ven-gstin" label="GSTIN (optional)" name="gstin" maxLength={15} />
          </ActionForm>
        )}
      </section>
      <section className="grid gap-3 rounded-xl border p-4" aria-label="Asset tags">
        <h2 className="font-medium">Asset tag format</h2>
        <p className="text-sm text-muted-foreground">
          Current: {tag.assetTag ?? "not set"}. Tokens: {"{CODE} {YYYY} {YY}"} and one {"{SEQ}"} or {"{SEQ:n}"}, for example {"AST-{SEQ:5}"}. Existing tags can always be entered as they are.
          {tag.hasAssets && " Assets already have tags: only the school administrator can change the format."}
        </p>
        {tag.canEdit && (
          <ActionForm action={assetTagFormatAction} submit="Save format" keep className="grid gap-3 sm:grid-cols-[1fr_auto] sm:items-end">
            <TextField id="tag-format" label="Format" name="assetTag" maxLength={60} defaultValue={tag.assetTag ?? ""} />
          </ActionForm>
        )}
      </section>
    </div>
  );
}
