import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { integrationEnabled } from "../test-scope";
import { protectedCleanup } from "./run-cleanup";
import { ledgerClosureSteps } from "./run-closure";
import { prismaRunner, RunLedger } from "./run-ledger";
import { linkTeachingEmployee } from "./staff-fixture";

/**
 * Phase 7F-M3 — opening stock and asset register imports against real Postgres (Test branch only; needs the 7D
 * migration). Preview writes nothing; confirm writes opening RECEIPT movements + stock, and assets + CREATED events with
 * legacy tags verbatim and the custodian by employee code; a re-upload changes nothing; a changed file is refused;
 * Principal (read-only) is refused; audit rows carry ids/counts only. Cleanup is run-scoped.
 */
const enabled = integrationEnabled();
const load = async () => ({
  ...(await import("@/lib/db")),
  ...(await import("@/lib/auth/session")),
  ...(await import("@/lib/csv")),
  ...(await import("@/modules/inventory/setup.service")),
  ...(await import("@/modules/inventory/inventory-import.service")),
  ...(await import("@/modules/inventory/inventory-import.rules")),
});
const m = enabled ? await load() : (null as unknown as Awaited<ReturnType<typeof load>>);

describe.skipIf(!enabled)("inventory imports (integration)", () => {
  const run = `ii${Date.now().toString(36)}`;
  /** Exact ids this run created (owner rule 2026-12-16): afterAll deletes only these and rows found through them. */
  let ledger: RunLedger | undefined;
  /** Records a row this run created and returns it. */
  const own = <T extends { id: string } | null | undefined>(table: string, row: T): T => {
    ledger!.record(table, row?.id);
    return row;
  };
  const tag = `${run.toUpperCase()}/PC`;
  type Ctx = NonNullable<Awaited<ReturnType<typeof m.validateSessionToken>>>;
  let admin: Ctx, principal: Ctx;
  let item: string, store: string, staffCode: string;

  async function user(suffix: string, roleKey: string) {
    const role = await m.prisma.role.findUniqueOrThrow({ where: { key: roleKey } });
    return own("user", await m.prisma.user.create({ data: { username: `${run}-${suffix}`, displayName: `Synthetic ${suffix}`, passwordHash: "x", roles: { create: { roleId: role.id } } } }));
  }
  const login = async (id: string) => (await m.validateSessionToken((await m.createSession(id, { long: false })).token))!;
  const csv = (header: readonly string[], rows: string[][], name: string) => ({ bytes: new TextEncoder().encode(m.toCsv([...header], rows)), fileName: name });

  beforeAll(async () => {
    await (await import("./catalog-setup")).ensureCatalog();
    ledger = await RunLedger.begin(prismaRunner(m.prisma), run, "inventory-import");
    const adminUser = await user("adm", "SCHOOL_ADMIN");
    admin = await login(adminUser.id);
    principal = await login((await user("prin", "PRINCIPAL")).id);
    const staffId = await linkTeachingEmployee(m.prisma, run, adminUser.id, { ledger: ledger!, staffType: "NON_TEACHING" });
    staffCode = (await m.prisma.employee.findUniqueOrThrow({ where: { id: staffId }, select: { employeeCode: true } })).employeeCode;
    const consumables = (own("inventory_category", await m.createInventoryCategory(admin, { name: `${run} stationery`, kind: "CONSUMABLE" }))).id;
    own("inventory_category", await m.createInventoryCategory(admin, { name: `${run} computers`, kind: "ASSET" }));
    store = (own("inventory_location", await m.createInventoryLocation(admin, { name: `${run} main store`, kind: "STORE" }))).id;
    item = (await m.createInventoryItem(admin, { categoryId: consumables, name: `${run} chalk`, unit: "pcs", reorderLevel: null })).id;
  }, 300_000);

  afterAll(async () => {
    const { prisma } = m;
    if (!prisma) return;
    try {
      if (!ledger) return; // beforeAll failed before anything was created
      const db = prismaRunner(prisma);
      // Exact ids only: the ledger's rows and the rows that hang off them (foreign keys, created in this run).
      await protectedCleanup(db, ledger, (await ledgerClosureSteps(db, ledger)).steps);
    } finally {
      await prisma.$disconnect();
    }
  }, 300_000);

  it("opening stock: preview writes nothing; confirm records receipts; a re-upload is all skipped; a changed file is refused", async () => {
    const f = csv(m.OPENING_STOCK_HEADER, [[`${run} chalk`, `${run} main store`, "40"]], "open.csv");
    const p = await m.previewOpeningStock(admin, f);
    expect(p.canConfirm).toBe(true);
    expect(await m.prisma.inventoryMovement.count({ where: { itemId: item } })).toBe(0);
    await expect(m.confirmOpeningStock(admin, { digest: p.digest, ...csv(m.OPENING_STOCK_HEADER, [[`${run} chalk`, `${run} main store`, "41"]], "open.csv") })).rejects.toMatchObject({ name: "ConflictError" });
    expect(await m.confirmOpeningStock(admin, { digest: p.digest, ...f })).toMatchObject({ lines: 1, units: 40 });
    const mv = await m.prisma.inventoryMovement.findMany({ where: { itemId: item }, select: { kind: true, quantity: true, balanceAfter: true, reference: true } });
    expect(mv).toEqual([{ kind: "RECEIPT", quantity: 40, balanceAfter: 40, reference: m.OPENING_REFERENCE }]);
    expect((await m.prisma.inventoryStock.findUniqueOrThrow({ where: { itemId_locationId: { itemId: item, locationId: store } } })).quantity).toBe(40);
    const again = await m.previewOpeningStock(admin, f);
    expect(again.plan.counts).toMatchObject({ lines: 0, skipped: 1 });
    expect(again.canConfirm).toBe(false);
    const a = await m.prisma.auditLog.findFirst({ where: { action: "inventory.opening_import", actorId: admin.userId }, orderBy: { id: "desc" }, select: { after: true } });
    expect(a?.after).toMatchObject({ lines: 1, units: 40 });
  });

  it("asset register: legacy tag verbatim, custodian by employee code → IN_USE with a CREATED event; re-upload skipped", async () => {
    const H = m.ASSET_IMPORT_HEADER;
    const row = (cells: Record<string, string>) => H.map((h) => cells[h] ?? "");
    const f = csv(H, [row({ "Asset Tag": tag, Name: `${run} desktop`, Category: `${run} computers`, Location: `${run} main store`, "Custodian Employee Code": staffCode, "Purchase Cost": "32000" })], "assets.csv");
    const p = await m.previewAssetImport(admin, f);
    expect(p.plan.problems, JSON.stringify(p.plan.problems)).toEqual([]);
    const r = await m.confirmAssetImport(admin, { digest: p.digest, ...f });
    expect(r).toMatchObject({ assets: 1, legacyTags: 1, generatedTags: 0 });
    const asset = await m.prisma.asset.findFirstOrThrow({ where: { assetTag: tag }, select: { id: true, status: true, custodianEmployeeId: true, purchaseCost: true } });
    expect(asset.status).toBe("IN_USE");
    expect(asset.custodianEmployeeId).not.toBeNull();
    expect(asset.purchaseCost?.toString()).toBe("32000");
    expect(await m.prisma.assetEvent.count({ where: { assetId: asset.id, kind: "CREATED" } })).toBe(1);
    expect((await m.previewAssetImport(admin, f)).plan.counts).toMatchObject({ assets: 0, skipped: 1 });
  });

  it("RBAC: Principal (inventory.read only) can't download, check or import", async () => {
    const f = csv(m.OPENING_STOCK_HEADER, [[`${run} chalk`, `${run} main store`, "1"]], "x.csv");
    await expect(m.inventoryImportTemplate(principal, "opening", "csv")).rejects.toMatchObject({ name: "ForbiddenError" });
    await expect(m.previewOpeningStock(principal, f)).rejects.toMatchObject({ name: "ForbiddenError" });
    await expect(m.confirmAssetImport(principal, { digest: "0".repeat(64), ...f })).rejects.toMatchObject({ name: "ForbiddenError" });
  });
});
