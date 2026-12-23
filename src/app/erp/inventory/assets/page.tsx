import Link from "next/link";
import { requireAuth } from "@/lib/auth/context";
import { getAssetTagFormat, listAssets } from "@/modules/inventory/assets.service";
import { canManageInventory, canReadInventory } from "@/modules/inventory/inventory.policy";
import { assetListSchema } from "@/modules/inventory/inventory.schemas";
import { ASSET_STATUS_LABEL, ASSET_STATUSES } from "@/modules/inventory/stock-rules";
import { inventoryFormOptions } from "@/modules/inventory/stock.service";
import { SelectField, TextField } from "@/components/erp/form";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NotPermitted } from "@/components/erp/not-permitted";
import { PageHeader } from "@/components/erp/page-header";
import { createAssetAction } from "../actions";
import { ActionForm } from "@/components/erp/action-form";
import { InventoryTabs } from "../inventory-tabs";

export const metadata = { title: "Assets" };

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
const SELECT = "h-11 w-full rounded-lg border border-input bg-background px-3 text-base sm:text-sm";

/** Phase 7D-M3 — asset register (search by tag / name / serial) and registration (inventory.manage). */
export default async function AssetsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const ctx = await requireAuth();
  if (!canReadInventory(ctx)) return <NotPermitted />;
  const sp = await searchParams;
  const parsed = assetListSchema.safeParse({ q: one(sp.q) ?? "", status: one(sp.status) ?? "", page: one(sp.page) ?? "1" });
  const filter = parsed.success ? parsed.data : { q: "", status: "" as const, page: 1 };
  const r = await listAssets(ctx, filter);
  const manage = canManageInventory(ctx);
  const [opts, tag] = manage ? await Promise.all([inventoryFormOptions(ctx), getAssetTagFormat(ctx)]) : [null, null];
  const assetCats = opts?.categories.filter((c) => c.kind === "ASSET") ?? [];
  const pages = Math.max(1, Math.ceil(r.total / r.pageSize));
  const pageHref = (p: number) => `?${new URLSearchParams({ q: filter.q, status: filter.status, page: String(p) })}`;
  return (
    <div className="mx-auto grid max-w-5xl gap-4">
      <PageHeader title="Assets" description="Furniture, equipment and devices, each with its own tag, place and custodian." />
      <InventoryTabs current="assets" manage={manage} />
      <form method="get" className="grid gap-3 sm:grid-cols-[1fr_12rem_auto] sm:items-end">
        <div className="grid gap-1.5">
          <Label htmlFor="aq">Tag, name or serial number</Label>
          <Input id="aq" name="q" defaultValue={filter.q} maxLength={100} className="h-11" />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="ast">Status</Label>
          <select id="ast" name="status" defaultValue={filter.status} className={SELECT}>
            <option value="">All</option>
            {ASSET_STATUSES.map((s) => (
              <option key={s} value={s}>
                {ASSET_STATUS_LABEL[s]}
              </option>
            ))}
          </select>
        </div>
        <Button type="submit" variant="outline" className="min-h-11">
          Search
        </Button>
      </form>
      <p className="text-sm text-muted-foreground">
        {r.total} asset{r.total === 1 ? "" : "s"}.
      </p>
      {r.rows.length > 0 && (
        <ul className="grid gap-2">
          {r.rows.map((a) => (
            <li key={a.id} className="grid gap-1 rounded-xl border p-3 text-sm sm:grid-cols-[10rem_1fr_auto] sm:items-center sm:gap-3">
              <Link href={`/erp/inventory/assets/${a.id}`} className="pointer-coarse:inline-flex pointer-coarse:min-h-11 pointer-coarse:min-w-11 pointer-coarse:items-center font-mono underline-offset-4 hover:underline">
                {a.assetTag}
              </Link>
              <span>
                {a.name} <span className="text-muted-foreground">· {a.category} · {a.location}{a.custodian ? ` · with ${a.custodian}` : ""}</span>
              </span>
              <Badge variant={a.status === "DISPOSED" || a.status === "LOST" ? "destructive" : "secondary"}>{ASSET_STATUS_LABEL[a.status]}</Badge>
            </li>
          ))}
        </ul>
      )}
      {pages > 1 && (
        <nav aria-label="Pages" className="flex items-center justify-between gap-2 text-sm">
          {filter.page > 1 ? <Link href={pageHref(filter.page - 1)} className="inline-flex min-h-11 items-center underline">Previous</Link> : <span />}
          <span>
            Page {filter.page} of {pages}
          </span>
          {filter.page < pages ? <Link href={pageHref(filter.page + 1)} className="inline-flex min-h-11 items-center underline">Next</Link> : <span />}
        </nav>
      )}
      {manage && (
        <section className="grid gap-3 rounded-xl border p-4" aria-label="Register an asset">
          <h2 className="font-medium">Register an asset</h2>
          {assetCats.length === 0 || (opts?.locations.length ?? 0) === 0 ? (
            <p className="text-sm text-muted-foreground">
              Add an asset category and a location first (<Link href="/erp/inventory/setup" className="underline">Setup</Link>).
            </p>
          ) : (
            <ActionForm action={createAssetAction} submit="Register" className="grid gap-3 sm:grid-cols-2">
              <SelectField id="na-cat" label="Category" name="categoryId" options={assetCats.map((c) => ({ value: c.id, label: c.name }))} />
              <TextField id="na-name" label="Name" name="name" required maxLength={120} hint="For example: Desktop computer, Steel almirah." />
              <SelectField id="na-loc" label="Location" name="locationId" options={opts!.locations.map((l) => ({ value: l.id, label: l.name }))} />
              <SelectField id="na-cust" label="Custodian (optional)" name="custodianEmployeeId" options={[{ value: "", label: "— (in store)" }, ...opts!.staff.map((s) => ({ value: s.id, label: s.label }))]} />
              <TextField id="na-make" label="Make / model (optional)" name="makeModel" maxLength={120} />
              <TextField id="na-serial" label="Serial number (optional)" name="serialNo" maxLength={60} />
              <TextField id="na-bought" label="Purchased on (optional)" name="purchasedOn" type="date" />
              <TextField id="na-cost" label="Cost (₹, optional)" name="purchaseCost" inputMode="decimal" maxLength={13} />
              <SelectField id="na-vendor" label="Vendor (optional)" name="vendorId" options={[{ value: "", label: "—" }, ...opts!.vendors.map((v) => ({ value: v.id, label: v.name }))]} />
              <TextField id="na-warranty" label="Warranty until (optional)" name="warrantyUntil" type="date" />
              <TextField
                id="na-tag"
                label="Existing tag (optional)"
                name="legacyTag"
                maxLength={30}
                hint={tag?.assetTag ? `Leave empty for the next tag (${tag.assetTag}).` : "No tag format is set: enter the asset's existing tag, or set a format under Setup."}
              />
            </ActionForm>
          )}
        </section>
      )}
    </div>
  );
}
