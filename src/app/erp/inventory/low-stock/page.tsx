import { requireAuth } from "@/lib/auth/context";
import { canReadInventory } from "@/modules/inventory/inventory.policy";
import { listStock } from "@/modules/inventory/stock.service";
import { NotPermitted } from "@/components/erp/not-permitted";
import { PageHeader } from "@/components/erp/page-header";
import { InventoryTabs } from "../inventory-tabs";
import { StockList } from "../stock-list";

export const metadata = { title: "Low stock" };

/** Phase 7D-M2 — items at or below their reorder level (the daily alert links here). */
export default async function LowStockPage() {
  const ctx = await requireAuth();
  if (!canReadInventory(ctx)) return <NotPermitted />;
  const r = await listStock(ctx, { q: "", low: "1", page: 1 });
  return (
    <div className="mx-auto grid max-w-5xl gap-4">
      <PageHeader title="Low stock" description="Items at or below their reorder level, across all locations." />
      <InventoryTabs current="low" />
      <p className="text-sm text-muted-foreground">
        {r.total} item{r.total === 1 ? "" : "s"} to reorder{r.total > r.pageSize ? ` (first ${r.pageSize} shown)` : ""}.
      </p>
      <StockList rows={r.rows} />
    </div>
  );
}
