import Link from "next/link";
import { requireAuth } from "@/lib/auth/context";
import { listMaintenanceDue } from "@/modules/inventory/assets.service";
import { canReadInventory } from "@/modules/inventory/inventory.policy";
import { Badge } from "@/components/ui/badge";
import { NotPermitted } from "@/components/erp/not-permitted";
import { PageHeader } from "@/components/erp/page-header";
import { InventoryTabs } from "../inventory-tabs";

export const metadata = { title: "Maintenance due" };

/** Phase 7D-M3 — asset maintenance due within 30 days or overdue (the daily alert links here). */
export default async function MaintenanceDuePage() {
  const ctx = await requireAuth();
  if (!canReadInventory(ctx)) return <NotPermitted />;
  const r = await listMaintenanceDue(ctx, 30);
  return (
    <div className="mx-auto grid max-w-4xl gap-4">
      <PageHeader title="Maintenance due" description="Next service, AMC or inspection dates in the coming 30 days, and any overdue." />
      <InventoryTabs current="maintenance" />
      {r.rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">Nothing due.</p>
      ) : (
        <ul className="grid gap-2">
          {r.rows.map((m) => (
            <li key={m.id} className="flex flex-wrap items-center gap-2 rounded-xl border p-3 text-sm">
              <Link href={`/erp/inventory/assets/${m.asset.id}`} className="font-mono underline-offset-4 hover:underline">
                {m.asset.assetTag}
              </Link>
              <span>{m.asset.name}</span>
              <span className="text-muted-foreground">
                {m.kind.toLowerCase()} due {m.nextDueOn}
              </span>
              {m.overdue && <Badge variant="destructive">Overdue</Badge>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
