import { requireAuth } from "@/lib/auth/context";
import { INVENTORY_TEMPLATE_MESSAGES } from "@/lib/http/export-errors";
import { canManageInventory } from "@/modules/inventory/inventory.policy";
import { Button } from "@/components/ui/button";
import { NotPermitted } from "@/components/erp/not-permitted";
import { PageHeader } from "@/components/erp/page-header";
import { InventoryTabs } from "../inventory-tabs";
import { InventoryImportForm } from "./import-form";

export const metadata = { title: "Import inventory" };

function Templates({ kind }: { kind: "opening" | "assets" }) {
  return (
    <div className="flex flex-col gap-2 sm:flex-row">
      {(["xlsx", "csv"] as const).map((format) => (
        <form key={format} method="post" action="/api/v1/inventory/import/template">
          <input type="hidden" name="kind" value={kind} />
          <input type="hidden" name="format" value={format} />
          <Button type="submit" variant="outline" className="min-h-11 w-full sm:w-fit">
            Template ({format.toUpperCase()})
          </Button>
        </form>
      ))}
    </div>
  );
}

/** Phase 7F-M3 (O31) — go-live opening stock and asset register. Items, categories, locations and vendors come first. */
export default async function InventoryImportPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const ctx = await requireAuth();
  if (!canManageInventory(ctx)) return <NotPermitted />;
  const code = (await searchParams).template;
  const templateError = typeof code === "string" && code in INVENTORY_TEMPLATE_MESSAGES ? INVENTORY_TEMPLATE_MESSAGES[code as keyof typeof INVENTORY_TEMPLATE_MESSAGES] : null;
  return (
    <div className="mx-auto grid max-w-3xl grid-cols-1 gap-4">
      <PageHeader title="Import inventory" description="Bring in what the school already has: the stock on hand and the asset register." />
      <InventoryTabs current="import" manage />
      {templateError && (
        <p role="alert" className="text-sm text-destructive">
          {templateError}
        </p>
      )}
      <section aria-labelledby="open-h" className="grid gap-3 rounded-xl border p-4">
        <h2 id="open-h" className="font-medium">
          Opening stock
        </h2>
        <p className="text-sm text-muted-foreground">
          One row per item and location with the count on hand today. Items and locations must already exist. Each line is recorded as a receipt marked &ldquo;Opening stock (import)&rdquo;; a line that already has
          its opening stock is skipped, so importing the file again changes nothing.
        </p>
        <Templates kind="opening" />
        <InventoryImportForm kind="opening" />
      </section>
      <section aria-labelledby="asset-h" className="grid gap-3 rounded-xl border p-4">
        <h2 id="asset-h" className="font-medium">
          Asset register
        </h2>
        <p className="text-sm text-muted-foreground">
          One row per asset. Write the tag exactly as on the asset, or leave it blank to tag it from the tag format. The custodian is the staff member&apos;s employee code. Categories, locations and vendors
          must already exist.
        </p>
        <Templates kind="assets" />
        <InventoryImportForm kind="assets" />
      </section>
    </div>
  );
}
