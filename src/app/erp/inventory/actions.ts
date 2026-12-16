"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { requireAuth } from "@/lib/auth/context";
import { fromError, fromZod, rethrowIfNavigation, type ActionState } from "@/lib/action-state";
import type { AuthContext } from "@/lib/rbac/authorize";
import {
  adjustSchema,
  assetStatusSchema,
  assetTagFormatSchema,
  closeMaintenanceSchema,
  createAssetSchema,
  createCategorySchema,
  createItemSchema,
  createLocationSchema,
  createVendorSchema,
  decideDisposalSchema,
  issueStockSchema,
  moveAssetSchema,
  openMaintenanceSchema,
  proposeDisposalSchema,
  receiveSchema,
  reverseSchema,
  toggleMasterSchema,
  transferSchema,
  updateItemSchema,
  writeOffSchema,
} from "@/modules/inventory/inventory.schemas";
import {
  closeMaintenance,
  createAsset,
  decideDisposal,
  moveAsset,
  openMaintenance,
  proposeDisposal,
  setAssetStatus,
  updateAssetTagFormat,
} from "@/modules/inventory/assets.service";
import { createInventoryCategory, createInventoryItem, createInventoryLocation, createInventoryVendor, removeInventoryItem, setMasterActive, updateInventoryItem } from "@/modules/inventory/setup.service";
import { adjustStock, issueStock, receiveStock, reverseMovement, transferStock, writeOffStock } from "@/modules/inventory/stock.service";

/** Phase 7D inventory actions: requireAuth → Zod (.strict) → service → refresh. Form fields map 1:1 to schema keys. */
const refresh = () => revalidatePath("/erp/inventory", "layout");

/** FormData → plain object of string values (only the schema's keys survive the strict parse). */
function fields(fd: FormData): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of fd.entries()) if (typeof v === "string" && !k.startsWith("$ACTION")) out[k] = v;
  return out;
}

async function run<S extends z.ZodType>(schema: S, fd: FormData, call: (ctx: AuthContext, data: z.output<S>) => Promise<string>): Promise<ActionState> {
  const ctx = await requireAuth();
  const parsed = schema.safeParse(fields(fd));
  if (!parsed.success) return fromZod(parsed.error);
  try {
    const message = await call(ctx, parsed.data);
    refresh();
    return { ok: true, message };
  } catch (e) {
    rethrowIfNavigation(e);
    return fromError(e);
  }
}

type A = (prev: ActionState, fd: FormData) => Promise<ActionState>;

export const createCategoryAction: A = async (_p, fd) => run(createCategorySchema, fd, async (c, d) => (await createInventoryCategory(c, d), "Category added."));
export const createLocationAction: A = async (_p, fd) => run(createLocationSchema, fd, async (c, d) => (await createInventoryLocation(c, d), "Location added."));
export const createVendorAction: A = async (_p, fd) => run(createVendorSchema, fd, async (c, d) => (await createInventoryVendor(c, d), "Vendor added."));
export const toggleMasterAction: A = async (_p, fd) => run(toggleMasterSchema, fd, async (c, d) => (await setMasterActive(c, { kind: d.kind, id: d.id, active: d.active === "on" }), d.active === "on" ? "Reactivated." : "Deactivated."));
export const assetTagFormatAction: A = async (_p, fd) => run(assetTagFormatSchema, fd, async (c, d) => (await updateAssetTagFormat(c, d), "Tag format saved."));

export const createItemAction: A = async (_p, fd) => {
  let id: string | null = null;
  const r = await run(createItemSchema, fd, async (c, d) => ((id = (await createInventoryItem(c, d)).id), "Item added."));
  if (id) redirect(`/erp/inventory/items/${id}`);
  return r;
};
export const updateItemAction: A = async (_p, fd) => run(updateItemSchema, fd, async (c, d) => (await updateInventoryItem(c, d), "Item saved."));
export const removeItemAction: A = async (_p, fd) => {
  let done = false;
  const r = await run(z.object({ id: z.string().trim().min(1).max(64) }).strict(), fd, async (c, d) => (await removeInventoryItem(c, d.id), (done = true), "Item removed."));
  if (done) redirect("/erp/inventory");
  return r;
};

export const receiveAction: A = async (_p, fd) => run(receiveSchema, fd, async (c, d) => `Received. Now ${(await receiveStock(c, d)).balance} here.`);
export const issueAction: A = async (_p, fd) => run(issueStockSchema, fd, async (c, d) => `Issued. ${(await issueStock(c, d)).balance} left here.`);
export const transferAction: A = async (_p, fd) => run(transferSchema, fd, async (c, d) => (await transferStock(c, d), "Transferred."));
export const adjustAction: A = async (_p, fd) => run(adjustSchema, fd, async (c, d) => `Adjusted by ${(await adjustStock(c, d)).delta}.`);
export const writeOffAction: A = async (_p, fd) => run(writeOffSchema, fd, async (c, d) => `Written off. ${(await writeOffStock(c, d)).balance} left here.`);
export const reverseAction: A = async (_p, fd) => run(reverseSchema, fd, async (c, d) => (await reverseMovement(c, d), "Reversed."));

export const createAssetAction: A = async (_p, fd) => {
  let id: string | null = null;
  const r = await run(createAssetSchema, fd, async (c, d) => {
    const a = await createAsset(c, d);
    id = a.id;
    return `Asset ${a.assetTag} registered.`;
  });
  if (id) redirect(`/erp/inventory/assets/${id}`);
  return r;
};
export const moveAssetAction: A = async (_p, fd) => run(moveAssetSchema, fd, async (c, d) => (await moveAsset(c, d), "Saved."));
export const assetStatusAction: A = async (_p, fd) => run(assetStatusSchema, fd, async (c, d) => (await setAssetStatus(c, d), "Status changed."));
export const openMaintenanceAction: A = async (_p, fd) => run(openMaintenanceSchema, fd, async (c, d) => (await openMaintenance(c, d), "Maintenance recorded."));
export const closeMaintenanceAction: A = async (_p, fd) => run(closeMaintenanceSchema, fd, async (c, d) => (await closeMaintenance(c, d), "Maintenance closed."));
export const proposeDisposalAction: A = async (_p, fd) => run(proposeDisposalSchema, fd, async (c, d) => (await proposeDisposal(c, d), "Disposal proposed. The principal decides it."));
export const decideDisposalAction: A = async (_p, fd) => run(decideDisposalSchema, fd, async (c, d) => (await decideDisposal(c, d), d.decision === "APPROVE" ? "Disposal approved." : "Disposal rejected."));
