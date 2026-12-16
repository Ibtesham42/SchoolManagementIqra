import { randomUUID } from "node:crypto";
import { audit } from "@/lib/audit";
import { prisma, type Tx } from "@/lib/db";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/errors";
import { todayInTimeZone } from "@/lib/format";
import type { AuthContext } from "@/lib/rbac/authorize";
import { activeStaffOptionsTx, lockStaffForRecordsTx, staffLabelsTx } from "@/modules/hr/hr.tx";
import { readAssetTagSettingsTx } from "@/modules/settings/settings.service";
import { assertInventoryManage, assertInventoryRead } from "./inventory.policy";
import { adjustmentDelta, applyDelta, isLowStock, lockOrder, reversalProblem, signedDelta, type MovementKind } from "./stock-rules";

/**
 * Phase 7D-M2 consumable stock (ADR-053). Every change = movement rows + on-hand rows in ONE transaction, under the §2.7
 * lock order: item rows FOR SHARE (not removed; serializes with removeInventoryItem) → stock rows FOR UPDATE ORDER BY
 * (item, location) → movements → quantities. On-hand never goes below zero (service check + CHECK ≥ 0). Movements are
 * append-only; a mistake is corrected by a REVERSAL (once per movement — unique reverses_id).
 */
const actorOf = (ctx: AuthContext) => ({ userId: ctx.userId, label: ctx.username, ipHash: ctx.ipHash, requestId: ctx.requestId });
const PAGE = 25;
const d = (s: string) => new Date(`${s}T00:00:00.000Z`);

interface Line {
  itemId: string;
  locationId: string;
  kind: MovementKind;
  delta: number;
  unitCost?: string | null;
  vendorId?: string | null;
  issuedToEmployeeId?: string | null;
  issuedToText?: string | null;
  reference?: string | null;
  reason?: string | null;
  reversesId?: string | null;
  transferGroupId?: string | null;
}

async function lockTimeout(tx: Tx) {
  await tx.$queryRaw`SELECT set_config('lock_timeout', '5s', true) AS lock_timeout`;
}

/** Today or earlier (school time zone); movements are never dated in the future. */
async function checkDay(tx: Tx, day: string) {
  const s = await readAssetTagSettingsTx(tx);
  if (day > todayInTimeZone(s.timezone ?? undefined)) throw new ValidationError("The date can't be in the future.", [{ path: "occurredOn", message: "Not in the future." }]);
}

/** The core: locks, checks, writes movements and on-hand. Returns the new balances per line. */
async function applyLinesTx(tx: Tx, ctx: AuthContext, lines: Line[], occurredOn: string): Promise<number[]> {
  await lockTimeout(tx);
  const itemIds = [...new Set(lines.map((l) => l.itemId))].sort();
  const items = await tx.$queryRaw<{ id: string; unit: string }[]>`SELECT id, unit FROM inventory_item WHERE id = ANY(${itemIds}::text[]) AND deleted_at IS NULL ORDER BY id FOR SHARE`;
  if (items.length !== itemIds.length) throw new NotFoundError("Item not found.");
  const unit = new Map(items.map((i) => [i.id, i.unit]));
  const locIds = [...new Set(lines.map((l) => l.locationId))];
  const locs = await tx.inventoryLocation.findMany({ where: { id: { in: locIds } }, select: { id: true, isActive: true } });
  if (locs.length !== locIds.length) throw new NotFoundError("Location not found.");
  // A deactivated location may still give stock out (to empty it) but never receives.
  for (const l of lines) if (l.delta > 0 && locs.find((x) => x.id === l.locationId)?.isActive === false) throw new ValidationError("That location is no longer in use.", [{ path: "locationId", message: "Inactive location." }]);
  const keys = lockOrder([...new Map(lines.map((l) => [`${l.itemId}|${l.locationId}`, { itemId: l.itemId, locationId: l.locationId }])).values()]);
  for (const k of keys) await tx.$executeRaw`INSERT INTO inventory_stock (item_id, location_id, quantity, version, updated_at) VALUES (${k.itemId}, ${k.locationId}, 0, 1, now()) ON CONFLICT DO NOTHING`;
  const onHand = new Map<string, number>();
  for (const k of keys) {
    const r = await tx.$queryRaw<{ quantity: number }[]>`SELECT quantity FROM inventory_stock WHERE item_id = ${k.itemId} AND location_id = ${k.locationId} FOR UPDATE`;
    onHand.set(`${k.itemId}|${k.locationId}`, r[0]?.quantity ?? 0);
  }
  const balances: number[] = [];
  for (const l of lines) {
    const key = `${l.itemId}|${l.locationId}`;
    const r = applyDelta(onHand.get(key)!, l.delta, unit.get(l.itemId) ?? "units");
    if ("problem" in r) throw new ValidationError(r.problem, [{ path: "quantity", message: r.problem }]);
    onHand.set(key, r.next);
    balances.push(r.next);
    await tx.inventoryMovement.create({
      data: {
        itemId: l.itemId,
        locationId: l.locationId,
        kind: l.kind,
        quantity: l.delta,
        balanceAfter: r.next,
        unitCost: l.unitCost ?? null,
        vendorId: l.vendorId ?? null,
        issuedToEmployeeId: l.issuedToEmployeeId ?? null,
        issuedToText: l.issuedToText ?? null,
        reference: l.reference ?? null,
        reason: l.reason ?? null,
        reversesId: l.reversesId ?? null,
        transferGroupId: l.transferGroupId ?? null,
        occurredOn: d(occurredOn),
        actorId: ctx.userId,
      },
      select: { id: true },
    });
  }
  for (const k of keys) {
    await tx.$executeRaw`UPDATE inventory_stock SET quantity = ${onHand.get(`${k.itemId}|${k.locationId}`)!}, version = version + 1, updated_at = now() WHERE item_id = ${k.itemId} AND location_id = ${k.locationId}`;
  }
  return balances;
}

export async function receiveStock(ctx: AuthContext, input: { itemId: string; locationId: string; quantity: number; unitCost: string | null; vendorId: string | null; reference: string | null; occurredOn: string }) {
  assertInventoryManage(ctx);
  return prisma.$transaction(async (tx) => {
    await checkDay(tx, input.occurredOn);
    if (input.vendorId && !(await tx.inventoryVendor.count({ where: { id: input.vendorId, isActive: true } }))) throw new NotFoundError("Vendor not found.");
    const [balance] = await applyLinesTx(tx, ctx, [{ itemId: input.itemId, locationId: input.locationId, kind: "RECEIPT", delta: signedDelta("RECEIPT", input.quantity), unitCost: input.unitCost, vendorId: input.vendorId, reference: input.reference }], input.occurredOn);
    await audit(tx, actorOf(ctx), { action: "inventory.stock.receive", entityType: "InventoryItem", entityId: input.itemId, after: { locationId: input.locationId, quantity: input.quantity, unitCost: input.unitCost, vendorId: input.vendorId, reference: input.reference } });
    return { balance };
  });
}

export async function issueStock(ctx: AuthContext, input: { itemId: string; locationId: string; quantity: number; employeeId: string | null; issuedToText: string | null; reference: string | null; occurredOn: string }) {
  assertInventoryManage(ctx);
  return prisma.$transaction(async (tx) => {
    await checkDay(tx, input.occurredOn);
    if (input.employeeId) {
      const e = await lockStaffForRecordsTx(tx, input.employeeId);
      if (!e || e.employmentStatus !== "ACTIVE") throw new ValidationError("Choose a current staff member.", [{ path: "employeeId", message: "Not a current staff member." }]);
    }
    const [balance] = await applyLinesTx(tx, ctx, [{ itemId: input.itemId, locationId: input.locationId, kind: "ISSUE", delta: signedDelta("ISSUE", input.quantity), issuedToEmployeeId: input.employeeId, issuedToText: input.issuedToText, reference: input.reference }], input.occurredOn);
    await audit(tx, actorOf(ctx), { action: "inventory.stock.issue", entityType: "InventoryItem", entityId: input.itemId, after: { locationId: input.locationId, quantity: input.quantity, employeeId: input.employeeId, reference: input.reference } });
    return { balance };
  });
}

export async function transferStock(ctx: AuthContext, input: { itemId: string; fromLocationId: string; toLocationId: string; quantity: number; occurredOn: string }) {
  assertInventoryManage(ctx);
  return prisma.$transaction(async (tx) => {
    await checkDay(tx, input.occurredOn);
    const group = randomUUID();
    const [from, to] = await applyLinesTx(
      tx,
      ctx,
      [
        { itemId: input.itemId, locationId: input.fromLocationId, kind: "TRANSFER_OUT", delta: signedDelta("TRANSFER_OUT", input.quantity), transferGroupId: group },
        { itemId: input.itemId, locationId: input.toLocationId, kind: "TRANSFER_IN", delta: signedDelta("TRANSFER_IN", input.quantity), transferGroupId: group },
      ],
      input.occurredOn,
    );
    await audit(tx, actorOf(ctx), { action: "inventory.stock.transfer", entityType: "InventoryItem", entityId: input.itemId, after: { from: input.fromLocationId, to: input.toLocationId, quantity: input.quantity, group } });
    return { from, to };
  });
}

/** Physical count: records the difference as an ADJUSTMENT (reason required). */
export async function adjustStock(ctx: AuthContext, input: { itemId: string; locationId: string; counted: number; reason: string; occurredOn: string }) {
  assertInventoryManage(ctx);
  return prisma.$transaction(async (tx) => {
    await checkDay(tx, input.occurredOn);
    await lockTimeout(tx);
    // §2.7: item FOR SHARE (and the location checked) before the stock row is created — a bad id is a 404, not an FK error.
    const item = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM inventory_item WHERE id = ${input.itemId} AND deleted_at IS NULL FOR SHARE`;
    if (!item[0]) throw new NotFoundError("Item not found.");
    if (!(await tx.inventoryLocation.count({ where: { id: input.locationId } }))) throw new NotFoundError("Location not found.");
    await tx.$executeRaw`INSERT INTO inventory_stock (item_id, location_id, quantity, version, updated_at) VALUES (${input.itemId}, ${input.locationId}, 0, 1, now()) ON CONFLICT DO NOTHING`;
    const cur = await tx.$queryRaw<{ quantity: number }[]>`SELECT quantity FROM inventory_stock WHERE item_id = ${input.itemId} AND location_id = ${input.locationId}`;
    const delta = adjustmentDelta(cur[0]?.quantity ?? 0, input.counted);
    if (delta === null) throw new ConflictError("The count matches the stock on record; nothing to adjust.");
    // applyLinesTx re-reads under the row lock: if another movement landed in between, the delta still applies to the
    // locked value, so re-check that the result equals the count.
    const [balance] = await applyLinesTx(tx, ctx, [{ itemId: input.itemId, locationId: input.locationId, kind: "ADJUSTMENT", delta, reason: input.reason }], input.occurredOn);
    if (balance !== input.counted) throw new ConflictError("The stock changed while you were counting. Reload and enter the count again.");
    await audit(tx, actorOf(ctx), { action: "inventory.stock.adjust", entityType: "InventoryItem", entityId: input.itemId, after: { locationId: input.locationId, delta, counted: input.counted, reason: input.reason } });
    return { balance, delta };
  });
}

export async function writeOffStock(ctx: AuthContext, input: { itemId: string; locationId: string; quantity: number; reason: string; occurredOn: string }) {
  assertInventoryManage(ctx);
  return prisma.$transaction(async (tx) => {
    await checkDay(tx, input.occurredOn);
    const [balance] = await applyLinesTx(tx, ctx, [{ itemId: input.itemId, locationId: input.locationId, kind: "WRITE_OFF", delta: signedDelta("WRITE_OFF", input.quantity), reason: input.reason }], input.occurredOn);
    await audit(tx, actorOf(ctx), { action: "inventory.stock.write_off", entityType: "InventoryItem", entityId: input.itemId, after: { locationId: input.locationId, quantity: input.quantity, reason: input.reason } });
    return { balance };
  });
}

/**
 * Reverses a movement (a transfer: both legs together). Lock order §2.7: original movement(s) FOR UPDATE ORDER BY id →
 * stock rows → reversal rows. Refused for a reversal, a reversed movement, or when stock no longer allows it.
 */
export async function reverseMovement(ctx: AuthContext, input: { movementId: string; reason: string }) {
  assertInventoryManage(ctx);
  return prisma.$transaction(async (tx) => {
    await lockTimeout(tx);
    const first = await tx.inventoryMovement.findUnique({ where: { id: input.movementId }, select: { transferGroupId: true } });
    if (!first) throw new NotFoundError("Movement not found.");
    const ids = first.transferGroupId
      ? (await tx.inventoryMovement.findMany({ where: { transferGroupId: first.transferGroupId }, select: { id: true }, orderBy: { id: "asc" }, take: 2 })).map((r) => r.id)
      : [input.movementId];
    await tx.$queryRaw`SELECT id FROM inventory_movement WHERE id = ANY(${ids}::text[]) ORDER BY id FOR UPDATE`;
    const originals = await tx.inventoryMovement.findMany({
      where: { id: { in: ids } },
      orderBy: { id: "asc" },
      select: { id: true, itemId: true, locationId: true, kind: true, quantity: true, reversedBy: { select: { id: true } } },
    });
    for (const o of originals) {
      const p = reversalProblem({ kind: o.kind, reversedById: o.reversedBy?.id ?? null });
      if (p) throw new ConflictError(p);
    }
    const today = todayInTimeZone((await readAssetTagSettingsTx(tx)).timezone ?? undefined);
    await applyLinesTx(tx, ctx, originals.map((o) => ({ itemId: o.itemId, locationId: o.locationId, kind: "REVERSAL" as const, delta: -o.quantity, reason: input.reason, reversesId: o.id })), today);
    await audit(tx, actorOf(ctx), { action: "inventory.stock.reverse", entityType: "InventoryMovement", entityId: input.movementId, after: { reversed: ids, reason: input.reason } });
    return { reversed: ids.length };
  });
}

// ───────────────────────────── Reads ─────────────────────────────

export async function listStock(ctx: AuthContext, filter: { q: string; low: "" | "1"; page: number }) {
  assertInventoryRead(ctx);
  const q = filter.q.trim().toLowerCase();
  const items = await prisma.inventoryItem.findMany({
    where: { deletedAt: null, ...(q ? { nameKey: { contains: q } } : {}) },
    orderBy: { nameKey: "asc" },
    take: 1000,
    select: { id: true, name: true, unit: true, reorderLevel: true, category: { select: { name: true } }, stock: { where: { quantity: { gt: 0 } }, select: { quantity: true, location: { select: { id: true, name: true } } } } },
  });
  const rows = items
    .map((i) => {
      const total = i.stock.reduce((a, s) => a + s.quantity, 0);
      return { id: i.id, name: i.name, unit: i.unit, category: i.category.name, reorderLevel: i.reorderLevel, total, low: isLowStock(total, i.reorderLevel), byLocation: i.stock.map((s) => ({ locationId: s.location.id, location: s.location.name, quantity: s.quantity })) };
    })
    .filter((r) => (filter.low ? r.low : true));
  return { total: rows.length, page: filter.page, pageSize: PAGE, rows: rows.slice((filter.page - 1) * PAGE, filter.page * PAGE), truncated: items.length === 1000 };
}

/** Stock card: one item's on-hand per location and its movements (newest first, 50 per page). */
export async function stockCard(ctx: AuthContext, itemId: string, page = 1) {
  assertInventoryRead(ctx);
  const item = await prisma.inventoryItem.findFirst({
    where: { id: itemId, deletedAt: null },
    select: { id: true, name: true, unit: true, reorderLevel: true, category: { select: { name: true } }, stock: { select: { quantity: true, location: { select: { id: true, name: true, isActive: true } } } } },
  });
  if (!item) throw new NotFoundError("Item not found.");
  const [count, moves] = await Promise.all([
    prisma.inventoryMovement.count({ where: { itemId } }),
    prisma.inventoryMovement.findMany({
      where: { itemId },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      skip: (page - 1) * 50,
      take: 50,
      select: { id: true, kind: true, quantity: true, balanceAfter: true, occurredOn: true, reference: true, reason: true, unitCost: true, issuedToEmployeeId: true, issuedToText: true, transferGroupId: true, createdAt: true, location: { select: { name: true } }, vendor: { select: { name: true } }, reversedBy: { select: { id: true } }, reversesId: true },
    }),
  ]);
  const staff = await staffLabelsTx(prisma, [...new Set(moves.map((m) => m.issuedToEmployeeId).filter((x): x is string => !!x))]);
  return {
    item: { id: item.id, name: item.name, unit: item.unit, category: item.category.name, reorderLevel: item.reorderLevel },
    byLocation: item.stock.map((s) => ({ locationId: s.location.id, location: s.location.name, active: s.location.isActive, quantity: s.quantity })),
    total: item.stock.reduce((a, s) => a + s.quantity, 0),
    movements: moves.map((m) => ({
      id: m.id,
      kind: m.kind,
      quantity: m.quantity,
      balanceAfter: m.balanceAfter,
      occurredOn: m.occurredOn.toISOString().slice(0, 10),
      location: m.location.name,
      vendor: m.vendor?.name ?? null,
      unitCost: m.unitCost?.toString() ?? null,
      issuedTo: m.issuedToEmployeeId ? (staff.get(m.issuedToEmployeeId)?.fullName ?? "Staff") : m.issuedToText,
      reference: m.reference,
      reason: m.reason,
      reversed: !!m.reversedBy,
      isReversal: m.reversesId !== null,
    })),
    page,
    pages: Math.max(1, Math.ceil(count / 50)),
  };
}

/** Pickers for the forms: active staff, active locations / vendors, consumable / asset categories. inventory.manage. */
export async function inventoryFormOptions(ctx: AuthContext) {
  assertInventoryManage(ctx);
  const [staff, locations, vendors, categories] = await Promise.all([
    activeStaffOptionsTx(prisma),
    prisma.inventoryLocation.findMany({ where: { isActive: true }, orderBy: { nameKey: "asc" }, take: 500, select: { id: true, name: true } }),
    prisma.inventoryVendor.findMany({ where: { isActive: true }, orderBy: { nameKey: "asc" }, take: 500, select: { id: true, name: true } }),
    prisma.inventoryCategory.findMany({ where: { isActive: true }, orderBy: { nameKey: "asc" }, take: 500, select: { id: true, name: true, kind: true } }),
  ]);
  return { staff, locations, vendors, categories };
}

/** Items at or below their reorder level (for the dashboard panel and the daily alert). Counts only. */
export async function lowStockCountTx(db: Tx | typeof prisma): Promise<number> {
  const rows = await db.$queryRaw<{ n: bigint }[]>`
    SELECT count(*) AS n FROM inventory_item i
    WHERE i.deleted_at IS NULL AND i.reorder_level IS NOT NULL
      AND COALESCE((SELECT sum(s.quantity) FROM inventory_stock s WHERE s.item_id = i.id), 0) <= i.reorder_level`;
  return Number(rows[0]?.n ?? 0);
}
