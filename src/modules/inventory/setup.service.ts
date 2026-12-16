import { audit } from "@/lib/audit";
import { prisma } from "@/lib/db";
import { isUniqueViolation } from "@/lib/db-errors";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/errors";
import type { AuthContext } from "@/lib/rbac/authorize";
import { assertInventoryManage, assertInventoryRead } from "./inventory.policy";
import { nameKey } from "./stock-rules";

/** Phase 7D-M2 masters: categories (CONSUMABLE / ASSET), locations, vendors, and consumable items. */
const actorOf = (ctx: AuthContext) => ({ userId: ctx.userId, label: ctx.username, ipHash: ctx.ipHash, requestId: ctx.requestId });
const duplicate = (what: string) => new ConflictError(`A ${what} with that name already exists.`);

export async function listMasters(ctx: AuthContext) {
  assertInventoryRead(ctx);
  const [categories, locations, vendors] = await Promise.all([
    prisma.inventoryCategory.findMany({ orderBy: [{ isActive: "desc" }, { nameKey: "asc" }], take: 500, select: { id: true, name: true, kind: true, isActive: true } }),
    prisma.inventoryLocation.findMany({ orderBy: [{ isActive: "desc" }, { nameKey: "asc" }], take: 500, select: { id: true, name: true, kind: true, isActive: true } }),
    prisma.inventoryVendor.findMany({ orderBy: [{ isActive: "desc" }, { nameKey: "asc" }], take: 500, select: { id: true, name: true, phone: true, gstin: true, isActive: true } }),
  ]);
  return { categories, locations, vendors };
}

export async function createInventoryCategory(ctx: AuthContext, input: { name: string; kind: "CONSUMABLE" | "ASSET" }) {
  assertInventoryManage(ctx);
  try {
    return await prisma.$transaction(async (tx) => {
      const c = await tx.inventoryCategory.create({ data: { name: input.name, nameKey: nameKey(input.name), kind: input.kind }, select: { id: true } });
      await audit(tx, actorOf(ctx), { action: "inventory.category.create", entityType: "InventoryCategory", entityId: c.id, after: input });
      return c;
    });
  } catch (e) {
    if (isUniqueViolation(e, "nameKey")) throw duplicate("category");
    throw e;
  }
}

export async function createInventoryLocation(ctx: AuthContext, input: { name: string; kind: "STORE" | "ROOM" | "LAB" | "OFFICE" | "OTHER" }) {
  assertInventoryManage(ctx);
  try {
    return await prisma.$transaction(async (tx) => {
      const c = await tx.inventoryLocation.create({ data: { name: input.name, nameKey: nameKey(input.name), kind: input.kind }, select: { id: true } });
      await audit(tx, actorOf(ctx), { action: "inventory.location.create", entityType: "InventoryLocation", entityId: c.id, after: input });
      return c;
    });
  } catch (e) {
    if (isUniqueViolation(e, "nameKey")) throw duplicate("location");
    throw e;
  }
}

export async function createInventoryVendor(ctx: AuthContext, input: { name: string; phone: string | null; gstin: string | null }) {
  assertInventoryManage(ctx);
  const data = { name: input.name, nameKey: nameKey(input.name), phone: input.phone, gstin: input.gstin?.toUpperCase() ?? null };
  try {
    return await prisma.$transaction(async (tx) => {
      const c = await tx.inventoryVendor.create({ data, select: { id: true } });
      await audit(tx, actorOf(ctx), { action: "inventory.vendor.create", entityType: "InventoryVendor", entityId: c.id, after: { name: input.name } });
      return c;
    });
  } catch (e) {
    if (isUniqueViolation(e, "nameKey")) throw duplicate("vendor");
    throw e;
  }
}

/** Deactivate / reactivate a master (never deleted: movements and assets point at it). */
const ENTITY = { category: "InventoryCategory", location: "InventoryLocation", vendor: "InventoryVendor" } as const;

export async function setMasterActive(ctx: AuthContext, input: { kind: "category" | "location" | "vendor"; id: string; active: boolean }) {
  assertInventoryManage(ctx);
  await prisma.$transaction(async (tx) => {
    const where = { id: input.id };
    const data = { isActive: input.active };
    const updated =
      input.kind === "category"
        ? await tx.inventoryCategory.updateMany({ where, data })
        : input.kind === "location"
          ? await tx.inventoryLocation.updateMany({ where, data })
          : await tx.inventoryVendor.updateMany({ where, data });
    if (updated.count === 0) throw new NotFoundError("Not found.");
    await audit(tx, actorOf(ctx), { action: `inventory.${input.kind}.${input.active ? "activate" : "deactivate"}`, entityType: ENTITY[input.kind], entityId: input.id, before: { isActive: !input.active }, after: { isActive: input.active } });
  });
}

export async function createInventoryItem(ctx: AuthContext, input: { categoryId: string; name: string; unit: string; reorderLevel: number | null }) {
  assertInventoryManage(ctx);
  try {
    return await prisma.$transaction(async (tx) => {
      const cat = await tx.inventoryCategory.findUnique({ where: { id: input.categoryId }, select: { kind: true, isActive: true } });
      if (!cat || !cat.isActive) throw new NotFoundError("Category not found.");
      if (cat.kind !== "CONSUMABLE") throw new ValidationError("Choose a consumables category (asset categories hold individually tagged assets).", [{ path: "categoryId", message: "Not a consumables category." }]);
      const item = await tx.inventoryItem.create({ data: { categoryId: input.categoryId, name: input.name, nameKey: nameKey(input.name), unit: input.unit, reorderLevel: input.reorderLevel }, select: { id: true } });
      await audit(tx, actorOf(ctx), { action: "inventory.item.create", entityType: "InventoryItem", entityId: item.id, after: input });
      return item;
    });
  } catch (e) {
    if (isUniqueViolation(e, "nameKey")) throw duplicate("item");
    throw e;
  }
}

export async function updateInventoryItem(ctx: AuthContext, input: { id: string; name: string; unit: string; reorderLevel: number | null }) {
  assertInventoryManage(ctx);
  try {
    await prisma.$transaction(async (tx) => {
      const before = await tx.inventoryItem.findFirst({ where: { id: input.id, deletedAt: null }, select: { name: true, unit: true, reorderLevel: true } });
      if (!before) throw new NotFoundError("Item not found.");
      await tx.inventoryItem.update({ where: { id: input.id }, data: { name: input.name, nameKey: nameKey(input.name), unit: input.unit, reorderLevel: input.reorderLevel } });
      await audit(tx, actorOf(ctx), { action: "inventory.item.update", entityType: "InventoryItem", entityId: input.id, before, after: { name: input.name, unit: input.unit, reorderLevel: input.reorderLevel } });
    });
  } catch (e) {
    if (isUniqueViolation(e, "nameKey")) throw duplicate("item");
    throw e;
  }
}

/** Soft delete — only when nothing is on hand anywhere (history stays). */
export async function removeInventoryItem(ctx: AuthContext, itemId: string) {
  assertInventoryManage(ctx);
  await prisma.$transaction(async (tx) => {
    const locked = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM inventory_item WHERE id = ${itemId} AND deleted_at IS NULL FOR UPDATE`;
    if (!locked[0]) throw new NotFoundError("Item not found.");
    const onHand = await tx.inventoryStock.aggregate({ where: { itemId }, _sum: { quantity: true } });
    if ((onHand._sum.quantity ?? 0) > 0) throw new ConflictError("Issue, transfer or write off the remaining stock before removing the item.");
    await tx.inventoryItem.update({ where: { id: itemId }, data: { deletedAt: new Date() } });
    await audit(tx, actorOf(ctx), { action: "inventory.item.remove", entityType: "InventoryItem", entityId: itemId });
  });
}
