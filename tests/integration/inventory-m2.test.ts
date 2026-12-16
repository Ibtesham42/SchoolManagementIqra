import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { integrationEnabled } from "../test-scope";
import { linkTeachingEmployee, removeStaffFixtures } from "./staff-fixture";

/**
 * Phase 7D-M2 / M3 against real Postgres (Test branch only, S-05 guard). PHASE_7_PLAN 7D acceptance:
 * - stock never negative: 20 parallel issues of 1 against 10 → exactly 10 succeed, 0 left;
 * - crossing transfers A→B / B→A in parallel finish (no deadlock) and keep the total;
 * - a reversal is refused twice and when the stock no longer allows it; a transfer reverses both legs;
 * - a count records the difference; low-stock counts the item;
 * - asset tags: parallel registrations → distinct consecutive tags; a legacy tag kept and its duplicate refused;
 * - disposal maker-checker: School Admin can't decide; the proposer (Super Admin) can't decide their own; Principal
 *   approves → DISPOSED, custodian cleared, history row; a disposed asset can't move;
 * - RBAC: Principal / VP can't write stock; VP can't decide.
 * The asset tag format is set for this suite (unique per run) and put back in afterAll.
 */
const enabled = integrationEnabled();

const load = async () => ({
  ...(await import("@/lib/db")),
  ...(await import("@/lib/auth/session")),
  ...(await import("@/modules/inventory/setup.service")),
  ...(await import("@/modules/inventory/stock.service")),
  ...(await import("@/modules/inventory/assets.service")),
});
const m = enabled ? await load() : (null as unknown as Awaited<ReturnType<typeof load>>);

describe.skipIf(!enabled)("Inventory 7D-M2 / M3 (integration)", () => {
  const run = `iv${Date.now().toString(36)}`;
  const tag = Math.random().toString(36).slice(2, 6).toUpperCase().replace(/[^A-Z0-9]/g, "Q");
  const day = "2026-01-15";
  type Ctx = NonNullable<Awaited<ReturnType<typeof m.validateSessionToken>>>;
  let admin: Ctx, principal: Ctx, vp: Ctx, superAdmin: Ctx;
  let consumables: string, assets: string, storeA: string, storeB: string, item: string, staffId: string;
  let before: { idFormats: unknown } = { idFormats: null };

  async function user(suffix: string, roleKey: string) {
    const role = await m.prisma.role.findUniqueOrThrow({ where: { key: roleKey } });
    return m.prisma.user.create({ data: { username: `${run}-${suffix}`, displayName: `Synthetic ${suffix}`, passwordHash: "x", roles: { create: { roleId: role.id } } } });
  }
  const login = async (id: string) => (await m.validateSessionToken((await m.createSession(id, { long: false })).token))!;
  const onHand = async (itemId: string, locationId: string) =>
    (await m.prisma.inventoryStock.findUnique({ where: { itemId_locationId: { itemId, locationId } }, select: { quantity: true } }))?.quantity ?? 0;
  const newItem = async (name: string, reorderLevel: number | null = null) => (await m.createInventoryItem(admin, { categoryId: consumables, name: `${run} ${name}`, unit: "pcs", reorderLevel })).id;
  const receive = (itemId: string, locationId: string, quantity: number) => m.receiveStock(admin, { itemId, locationId, quantity, unitCost: "12.50", vendorId: null, reference: null, occurredOn: day });
  const register = (name: string, legacyTag: string | null = null, custodianEmployeeId: string | null = null) =>
    m.createAsset(admin, { categoryId: assets, name: `${run} ${name}`, makeModel: null, serialNo: null, purchasedOn: day, purchaseCost: "45000.00", vendorId: null, warrantyUntil: null, locationId: storeA, custodianEmployeeId, legacyTag });

  beforeAll(async () => {
    await (await import("./catalog-setup")).ensureCatalog();
    before = { idFormats: (await m.prisma.schoolSetting.findUniqueOrThrow({ where: { id: "default" }, select: { idFormats: true } })).idFormats };
    const adminUser = await user("adm", "SCHOOL_ADMIN");
    admin = await login(adminUser.id);
    principal = await login((await user("prin", "PRINCIPAL")).id);
    vp = await login((await user("vp", "VICE_PRINCIPAL")).id);
    superAdmin = await login((await user("sa", "SUPER_ADMIN")).id);
    staffId = await linkTeachingEmployee(m.prisma, run, adminUser.id, { staffType: "NON_TEACHING" });
    consumables = (await m.createInventoryCategory(admin, { name: `${run} stationery`, kind: "CONSUMABLE" })).id;
    assets = (await m.createInventoryCategory(admin, { name: `${run} computers`, kind: "ASSET" })).id;
    storeA = (await m.createInventoryLocation(admin, { name: `${run} main store`, kind: "STORE" })).id;
    storeB = (await m.createInventoryLocation(admin, { name: `${run} science lab`, kind: "LAB" })).id;
    item = await newItem("chalk", 5);
  }, 300_000);

  afterAll(async () => {
    const { prisma } = m;
    if (!prisma) return;
    await prisma.schoolSetting.update({ where: { id: "default" }, data: { idFormats: (before.idFormats ?? {}) as object } });
    const items = (await prisma.inventoryItem.findMany({ where: { name: { startsWith: run } }, select: { id: true } })).map((i) => i.id);
    await prisma.inventoryMovement.deleteMany({ where: { itemId: { in: items }, reversesId: { not: null } } });
    await prisma.inventoryMovement.deleteMany({ where: { itemId: { in: items } } });
    await prisma.inventoryStock.deleteMany({ where: { itemId: { in: items } } });
    await prisma.inventoryItem.deleteMany({ where: { id: { in: items } } });
    const assetIds = (await prisma.asset.findMany({ where: { name: { startsWith: run } }, select: { id: true } })).map((a) => a.id);
    await prisma.assetDisposal.deleteMany({ where: { assetId: { in: assetIds } } });
    await prisma.assetMaintenance.deleteMany({ where: { assetId: { in: assetIds } } });
    await prisma.assetEvent.deleteMany({ where: { assetId: { in: assetIds } } });
    await prisma.asset.deleteMany({ where: { id: { in: assetIds } } });
    await prisma.inventoryCategory.deleteMany({ where: { name: { startsWith: run } } });
    await prisma.inventoryLocation.deleteMany({ where: { name: { startsWith: run } } });
    await prisma.inventoryVendor.deleteMany({ where: { name: { startsWith: run } } });
    // The shared asset_tag counter stays: a counter is never lowered.
    await removeStaffFixtures(prisma, run);
    await prisma.user.deleteMany({ where: { username: { startsWith: run } } });
    await prisma.$disconnect();
  }, 300_000);

  it("RBAC: Principal and VP read but can't write stock", async () => {
    await expect(m.listStock(principal, { q: run, low: "", page: 1 })).resolves.toMatchObject({ total: expect.any(Number) });
    await expect(m.receiveStock(principal, { itemId: item, locationId: storeA, quantity: 1, unitCost: null, vendorId: null, reference: null, occurredOn: day })).rejects.toMatchObject({ name: "ForbiddenError" });
    await expect(m.receiveStock(vp, { itemId: item, locationId: storeA, quantity: 1, unitCost: null, vendorId: null, reference: null, occurredOn: day })).rejects.toMatchObject({ name: "ForbiddenError" });
  });

  it("stock never goes negative: 20 parallel issues of 1 against 10 → exactly 10 succeed", async () => {
    await receive(item, storeA, 10);
    const results = await Promise.allSettled(
      Array.from({ length: 20 }, () => m.issueStock(admin, { itemId: item, locationId: storeA, quantity: 1, employeeId: staffId, issuedToText: null, reference: null, occurredOn: day })),
    );
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(10);
    // A shortage is a field error on Quantity ("Only N in stock here."), never a raw database error.
    for (const r of results) if (r.status === "rejected") expect(r.reason).toMatchObject({ name: "ValidationError", message: expect.stringMatching(/in stock here/) });
    expect(await onHand(item, storeA)).toBe(0);
    const issued = await m.prisma.inventoryMovement.aggregate({ where: { itemId: item, kind: "ISSUE" }, _sum: { quantity: true } });
    expect(issued._sum.quantity).toBe(-10);
    // Balances recorded on the movements agree with the final quantity.
    const last = await m.prisma.inventoryMovement.findFirstOrThrow({ where: { itemId: item, locationId: storeA }, orderBy: { createdAt: "desc" }, select: { balanceAfter: true } });
    expect(last.balanceAfter).toBe(0);
  }, 120_000);

  it("crossing transfers A→B and B→A in parallel finish without deadlock and keep the total", async () => {
    const pens = await newItem("pens");
    await receive(pens, storeA, 50);
    await receive(pens, storeB, 50);
    const results = await Promise.allSettled(
      Array.from({ length: 10 }, (_, i) =>
        m.transferStock(admin, { itemId: pens, fromLocationId: i % 2 ? storeA : storeB, toLocationId: i % 2 ? storeB : storeA, quantity: 3, occurredOn: day }),
      ),
    );
    expect(results.filter((r) => r.status === "rejected")).toHaveLength(0);
    expect((await onHand(pens, storeA)) + (await onHand(pens, storeB))).toBe(100);
    const legs = await m.prisma.inventoryMovement.groupBy({ by: ["transferGroupId"], where: { itemId: pens, transferGroupId: { not: null } }, _sum: { quantity: true }, _count: true });
    expect(legs).toHaveLength(10);
    for (const g of legs) {
      expect(g._count).toBe(2);
      expect(g._sum.quantity).toBe(0);
    }
  }, 120_000);

  it("reversal: once only, refused when the stock no longer allows it; a transfer reverses both legs", async () => {
    const paper = await newItem("paper");
    await receive(paper, storeA, 8);
    const receipt = await m.prisma.inventoryMovement.findFirstOrThrow({ where: { itemId: paper, kind: "RECEIPT" }, select: { id: true } });
    await m.issueStock(admin, { itemId: paper, locationId: storeA, quantity: 5, employeeId: null, issuedToText: "Class 7B", reference: null, occurredOn: day });
    await expect(m.reverseMovement(admin, { movementId: receipt.id, reason: "Wrong bill" })).rejects.toMatchObject({ name: "ValidationError", message: expect.stringMatching(/in stock here/) });
    expect(await onHand(paper, storeA)).toBe(3);

    const issue = await m.prisma.inventoryMovement.findFirstOrThrow({ where: { itemId: paper, kind: "ISSUE" }, select: { id: true } });
    const both = await Promise.allSettled([m.reverseMovement(admin, { movementId: issue.id, reason: "Returned" }), m.reverseMovement(admin, { movementId: issue.id, reason: "Returned" })]);
    expect(both.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(await onHand(paper, storeA)).toBe(8);
    const reversal = await m.prisma.inventoryMovement.findFirstOrThrow({ where: { reversesId: issue.id }, select: { id: true } });
    await expect(m.reverseMovement(admin, { movementId: reversal.id, reason: "Again" })).rejects.toMatchObject({ name: "ConflictError" });

    await m.transferStock(admin, { itemId: paper, fromLocationId: storeA, toLocationId: storeB, quantity: 4, occurredOn: day });
    const inLeg = await m.prisma.inventoryMovement.findFirstOrThrow({ where: { itemId: paper, kind: "TRANSFER_IN" }, select: { id: true } });
    await expect(m.reverseMovement(admin, { movementId: inLeg.id, reason: "Wrong lab" })).resolves.toEqual({ reversed: 2 });
    expect([await onHand(paper, storeA), await onHand(paper, storeB)]).toEqual([8, 0]);
  }, 120_000);

  it("a count records the difference; low stock counts the item; a stocked item can't be removed", async () => {
    const tape = await newItem("tape", 10);
    await receive(tape, storeA, 12);
    await expect(m.adjustStock(admin, { itemId: tape, locationId: storeA, counted: 12, reason: "Annual count", occurredOn: day })).rejects.toMatchObject({ name: "ConflictError" });
    await expect(m.adjustStock(admin, { itemId: tape, locationId: storeA, counted: 9, reason: "Annual count", occurredOn: day })).resolves.toEqual({ balance: 9, delta: -3 });
    const low = await m.listStock(admin, { q: `${run} tape`, low: "1", page: 1 });
    expect(low.rows.map((r) => r.id)).toContain(tape);
    expect(await m.lowStockCountTx(m.prisma)).toBeGreaterThanOrEqual(1);
    await expect(m.removeInventoryItem(admin, tape)).rejects.toMatchObject({ name: "ConflictError" });
  });

  it("asset tags: parallel registrations get distinct consecutive tags; a legacy tag is kept and its duplicate refused", async () => {
    await m.updateAssetTagFormat(superAdmin, { assetTag: `A${tag}-{SEQ:4}` });
    const made = await Promise.all(Array.from({ length: 5 }, (_, i) => register(`pc ${i}`)));
    const seqs = made.map((a) => Number(a.assetTag.split("-").pop())).sort((x, y) => x - y);
    expect(new Set(seqs).size).toBe(5);
    expect(seqs[4] - seqs[0]).toBe(4);
    for (const a of made) expect(a.assetTag).toMatch(new RegExp(`^A${tag}-\\d{4}$`));

    const legacy = `old/${tag}-7`;
    await expect(register("projector", legacy)).resolves.toMatchObject({ assetTag: legacy.toUpperCase() });
    await expect(register("projector copy", legacy)).rejects.toMatchObject({ name: "ConflictError" });
    // Assets exist now: only a settings.manage holder may change the format. School Admin holds settings.manage
    // (owner decision 2026-11-09), so it still can; a custom role with inventory.manage but not settings.manage is refused by the service check (no default role is such).
    await expect(m.updateAssetTagFormat(admin, { assetTag: `Z${tag}-{SEQ:4}` })).resolves.toBeUndefined();
    await m.updateAssetTagFormat(admin, { assetTag: `A${tag}-{SEQ:4}` });
  }, 120_000);

  it("asset move, maintenance and disposal maker-checker", async () => {
    const a = await register("laptop", null, staffId);
    let asset = await m.getAsset(admin, a.id);
    expect(asset.status).toBe("IN_USE");
    await m.moveAsset(admin, { id: a.id, version: asset.version, locationId: storeB, custodianEmployeeId: staffId, occurredOn: day, note: null });
    await expect(m.moveAsset(admin, { id: a.id, version: asset.version, locationId: storeA, custodianEmployeeId: null, occurredOn: day, note: null })).rejects.toMatchObject({ name: "ConflictError" });
    await m.openMaintenance(admin, { assetId: a.id, kind: "SERVICE", openedOn: day, vendorId: null, cost: "500.00", description: "Battery check", nextDueOn: "2026-02-01" });
    expect((await m.listMaintenanceDue(admin, 3650)).rows.some((r) => r.asset.id === a.id)).toBe(true);

    const p = await m.proposeDisposal(admin, { assetId: a.id, method: "SCRAPPED", reason: "Beyond repair", amountRecovered: null });
    await expect(m.proposeDisposal(admin, { assetId: a.id, method: "SOLD", reason: "Again", amountRecovered: "10.00" })).rejects.toMatchObject({ name: "ConflictError" });
    await expect(m.decideDisposal(admin, { id: p.id, version: 1, decision: "APPROVE", note: null })).rejects.toMatchObject({ name: "ForbiddenError" });
    await expect(m.decideDisposal(vp, { id: p.id, version: 1, decision: "APPROVE", note: null })).rejects.toMatchObject({ name: "ForbiddenError" });
    await m.decideDisposal(principal, { id: p.id, version: 1, decision: "APPROVE", note: "Agreed" });
    asset = await m.getAsset(admin, a.id);
    expect(asset).toMatchObject({ status: "DISPOSED", custodianEmployeeId: null, canManage: false, canPropose: false });
    expect(asset.events[0]).toMatchObject({ kind: "STATUS", toStatus: "DISPOSED" });
    await expect(m.moveAsset(admin, { id: a.id, version: asset.version, locationId: storeA, custodianEmployeeId: null, occurredOn: day, note: null })).rejects.toMatchObject({ name: "ConflictError" });

    // Super Admin holds both permissions but still can't decide a disposal they proposed.
    const b = await register("old printer");
    const own = await m.proposeDisposal(superAdmin, { assetId: b.id, method: "DONATED", reason: "Surplus", amountRecovered: null });
    await expect(m.decideDisposal(superAdmin, { id: own.id, version: 1, decision: "APPROVE", note: null })).rejects.toMatchObject({ name: "ForbiddenError" });
    await m.decideDisposal(principal, { id: own.id, version: 1, decision: "REJECT", note: "Still usable" });
    expect((await m.getAsset(admin, b.id)).status).toBe("IN_STORE");
  }, 120_000);
});
