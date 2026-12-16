import Link from "next/link";
import { requireAuth } from "@/lib/auth/context";
import { formatDate } from "@/lib/format";
import { listPendingDisposals } from "@/modules/inventory/assets.service";
import { canReadInventory } from "@/modules/inventory/inventory.policy";
import { SelectField, TextField } from "@/components/erp/form";
import { NotPermitted } from "@/components/erp/not-permitted";
import { PageHeader } from "@/components/erp/page-header";
import { decideDisposalAction } from "../actions";
import { ActionForm } from "@/components/erp/action-form";
import { InventoryTabs } from "../inventory-tabs";

export const metadata = { title: "Disposals" };

/** Phase 7D-M3 (O18) — disposals awaiting a decision; inventory.approve holders other than the proposer decide. */
export default async function DisposalsPage() {
  const ctx = await requireAuth();
  if (!canReadInventory(ctx)) return <NotPermitted />;
  const rows = await listPendingDisposals(ctx);
  return (
    <div className="mx-auto grid max-w-4xl gap-4">
      <PageHeader title="Disposals" description="Proposed by the store keeper, decided by the principal (never by the proposer)." />
      <InventoryTabs current="disposals" />
      {rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">Nothing awaiting a decision.</p>
      ) : (
        <ul className="grid gap-3">
          {rows.map((p) => (
            <li key={p.id} className="grid gap-2 rounded-xl border p-4 text-sm">
              <span>
                <Link href={`/erp/inventory/assets/${p.asset.id}`} className="font-mono underline-offset-4 hover:underline">
                  {p.asset.assetTag}
                </Link>{" "}
                {p.asset.name} · {p.method.toLowerCase()} — {p.reason}
                {p.amountRecovered ? ` · ₹${p.amountRecovered} recovered` : ""} · proposed {formatDate(p.proposedAt)}
              </span>
              {p.canDecide ? (
                <ActionForm action={decideDisposalAction} submit="Decide" keep className="grid gap-2 sm:grid-cols-[12rem_1fr_auto] sm:items-end">
                  <input type="hidden" name="id" value={p.id} />
                  <input type="hidden" name="version" value={p.version} />
                  <SelectField id={`dd-${p.id}`} label="Decision" name="decision" options={[{ value: "APPROVE", label: "Approve" }, { value: "REJECT", label: "Reject" }]} />
                  <TextField id={`dn-${p.id}`} label="Note (optional)" name="note" maxLength={300} />
                </ActionForm>
              ) : (
                <span className="text-xs text-muted-foreground">Awaiting the principal&apos;s decision.</span>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
