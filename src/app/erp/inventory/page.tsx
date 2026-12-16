import Link from "next/link";
import { requireAuth } from "@/lib/auth/context";
import { canManageInventory, canReadInventory } from "@/modules/inventory/inventory.policy";
import { stockListSchema } from "@/modules/inventory/inventory.schemas";
import { inventoryFormOptions, listStock } from "@/modules/inventory/stock.service";
import { SelectField, TextField } from "@/components/erp/form";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NotPermitted } from "@/components/erp/not-permitted";
import { PageHeader } from "@/components/erp/page-header";
import { createItemAction } from "./actions";
import { ActionForm } from "@/components/erp/action-form";
import { InventoryTabs } from "./inventory-tabs";
import { StockList } from "./stock-list";

export const metadata = { title: "Inventory" };

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

/** Phase 7D-M2 — consumable stock: on hand per item and location; new item (inventory.manage). */
export default async function InventoryPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const ctx = await requireAuth();
  if (!canReadInventory(ctx)) return <NotPermitted />;
  const sp = await searchParams;
  const parsed = stockListSchema.safeParse({ q: one(sp.q) ?? "", low: "", page: one(sp.page) ?? "1" });
  const filter = parsed.success ? parsed.data : { q: "", low: "" as const, page: 1 };
  const r = await listStock(ctx, filter);
  const manage = canManageInventory(ctx);
  const opts = manage ? await inventoryFormOptions(ctx) : null;
  const consumables = opts?.categories.filter((c) => c.kind === "CONSUMABLE") ?? [];
  const pages = Math.max(1, Math.ceil(r.total / r.pageSize));
  const pageHref = (p: number) => `?${new URLSearchParams({ q: filter.q, page: String(p) })}`;
  return (
    <div className="mx-auto grid max-w-5xl gap-4">
      <PageHeader title="Inventory" description="Consumables counted in whole units per location. Assets are tracked one by one under Assets." />
      <InventoryTabs current="stock" manage={manage} />
      <form method="get" className="grid gap-3 sm:grid-cols-[1fr_auto] sm:items-end">
        <div className="grid gap-1.5">
          <Label htmlFor="iq">Find an item</Label>
          <Input id="iq" name="q" defaultValue={filter.q} maxLength={100} className="h-11" />
        </div>
        <Button type="submit" variant="outline" className="min-h-11">
          Search
        </Button>
      </form>
      <p className="text-sm text-muted-foreground">
        {r.total} item{r.total === 1 ? "" : "s"}.{r.truncated ? " Showing the first 1,000 by name; search to narrow." : ""}
      </p>
      <StockList rows={r.rows} />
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
        <section className="grid gap-3 rounded-xl border p-4" aria-label="New item">
          <h2 className="font-medium">New item</h2>
          {consumables.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              Add a consumables category and a location first (<Link href="/erp/inventory/setup" className="underline">Setup</Link>).
            </p>
          ) : (
            <ActionForm action={createItemAction} submit="Add item" className="grid gap-3 sm:grid-cols-2">
              <SelectField id="ni-cat" label="Category" name="categoryId" options={consumables.map((c) => ({ value: c.id, label: c.name }))} />
              <TextField id="ni-name" label="Name" name="name" required maxLength={120} />
              <TextField id="ni-unit" label="Unit" name="unit" required maxLength={12} hint="For example: pcs, box, ream, litre." />
              <TextField id="ni-reorder" label="Reorder at (optional)" name="reorderLevel" inputMode="numeric" maxLength={7} hint="Alert when the total is at or below this." />
            </ActionForm>
          )}
        </section>
      )}
    </div>
  );
}
