import { describe, expect, it } from "vitest";
import { buildPermissionMap, type AuthContext } from "@/lib/rbac/authorize";
import { normalizeGrant, ROLES } from "@/lib/rbac/catalog";
import { canManageInventory } from "@/modules/inventory/inventory.policy";
import { confirmAssetImport, confirmOpeningStock, inventoryImportTemplate, previewAssetImport, previewOpeningStock } from "@/modules/inventory/inventory-import.service";
import { ASSET_IMPORT_EXAMPLE, ASSET_IMPORT_HEADER, assetImportLookups, OPENING_STOCK_EXAMPLE, OPENING_STOCK_HEADER, planAssetImport, planOpeningStock, type AssetImportContext } from "@/modules/inventory/inventory-import.rules";

/** Phase 7F-M3 — opening stock and asset register imports (pure planning) and who may run them. */
describe("planOpeningStock", () => {
  const ctx = {
    items: [{ id: "i1", nameKey: "a4 paper ream", isActive: true }, { id: "i2", nameKey: "chalk box", isActive: true }],
    locations: [{ id: "l1", nameKey: "main store", isActive: true }, { id: "l2", nameKey: "old shed", isActive: false }],
    alreadyOpened: new Set(["i2|l1"]),
  };
  const t = (...rows: string[][]) => [[...OPENING_STOCK_HEADER], ...rows];
  it("plans lines, skips (item, location) pairs that already have opening stock", () => {
    const p = planOpeningStock(t(["A4  Paper Ream", "Main store", "1,200"], ["Chalk box", "main store", "5"]), ctx);
    expect(p.problems).toEqual([]);
    expect(p.lines).toEqual([{ row: 2, itemId: "i1", locationId: "l1", quantity: 1200 }]);
    expect(p.counts).toEqual({ rows: 2, lines: 1, skipped: 1, units: 1200 });
  });
  it("refuses unknown items / locations, inactive locations, bad quantities and repeated pairs", () => {
    const p = planOpeningStock(t(["Pens", "Main store", "1"], ["A4 paper ream", "Nowhere", "1"], ["A4 paper ream", "Old shed", "1"], ["A4 paper ream", "Main store", "0"], ["A4 paper ream", "Main store", "2.5"], ["A4 paper ream", "Main store", "3"], ["A4 paper ream", "Main store", "4"]), ctx);
    expect(p.problems.map((x) => x.message)).toEqual([
      expect.stringMatching(/No item named "Pens"/),
      expect.stringMatching(/No location named "Nowhere"/),
      expect.stringMatching(/no longer in use/),
      expect.stringMatching(/whole number/),
      expect.stringMatching(/whole number/),
      expect.stringMatching(/on row 7/),
    ]);
  });
  it("file problems and the example row", () => {
    expect(planOpeningStock([["Item", "Quantity"]], ctx).fileProblem).toMatch(/Missing column: Location/);
    expect(planOpeningStock([[...OPENING_STOCK_HEADER]], ctx).fileProblem).toMatch(/no rows/);
    expect(OPENING_STOCK_EXAMPLE).toHaveLength(OPENING_STOCK_HEADER.length);
  });
});

describe("planAssetImport", () => {
  const H = [...ASSET_IMPORT_HEADER];
  type Cells = Partial<Record<(typeof ASSET_IMPORT_HEADER)[number], string>>;
  const BASE: Cells = { "Asset Tag": "lab/pc/07", Name: "Desktop computer", Category: "Computers", Location: "Computer lab" };
  const t = (...rows: Cells[]) => [H, ...rows.map((c) => H.map((h) => c[h] ?? ""))];
  const ctx = (over: Partial<AssetImportContext> = {}): AssetImportContext => ({
    categories: [{ id: "c1", nameKey: "computers", isActive: true, kind: "ASSET" }, { id: "c2", nameKey: "stationery", isActive: true, kind: "CONSUMABLE" }],
    locations: [{ id: "l1", nameKey: "computer lab", isActive: true }],
    vendors: [{ id: "v1", nameKey: "example traders", isActive: true }],
    custodians: new Set(["T/0042"]),
    existing: [],
    hasTagFormat: true,
    today: "2026-12-15",
    ...over,
  });
  const msgs = (rows: string[][], c = ctx()) => planAssetImport(rows, c).problems.map((p) => p.message).join(" | ");
  it("plans a valid row (tag canonical, custodian → in use later), counts legacy vs generated", () => {
    const p = planAssetImport(t(BASE, { ...BASE, "Asset Tag": "", "Serial No": "sn 1", "Custodian Employee Code": "t/0042", Vendor: "Example Traders", "Purchase Cost": "₹32,000", "Purchased On": "2021-07-15", "Warranty Until": "2024-07-14" }), ctx());
    expect(p.problems).toEqual([]);
    expect(p.assets[0]).toMatchObject({ assetTag: "LAB/PC/07", categoryId: "c1", locationId: "l1", custodianCode: null });
    expect(p.assets[1]).toMatchObject({ assetTag: null, serialNo: "sn 1", custodianCode: "T/0042", vendorId: "v1", purchaseCost: "32000" });
    expect(p.counts).toEqual({ rows: 2, assets: 2, skipped: 0, legacyTags: 1, generatedTags: 1, unrecognisable: 0 });
  });
  it("idempotent: same tag + same asset, or same (category, serial) for a blank tag → skipped", () => {
    const existing = [{ assetTag: "LAB/PC/07", categoryId: "c1", nameKey: "desktop computer", serialKey: "SN1" }];
    expect(planAssetImport(t(BASE, { ...BASE, "Asset Tag": "", "Serial No": "SN 1" }), ctx({ existing })).counts).toMatchObject({ assets: 0, skipped: 2 });
    expect(msgs(t({ ...BASE, Name: "Printer" }), ctx({ existing }))).toMatch(/already used by another asset/);
  });
  it("checks every field", () => {
    const cases: [Cells, RegExp][] = [
      [{ "Asset Tag": "LAB PC #7" }, /Asset Tag/],
      [{ Name: "" }, /Enter the asset's name/],
      [{ Category: "Furniture" }, /No category named/],
      [{ Category: "Stationery" }, /consumables category/],
      [{ Location: "Roof" }, /No location named/],
      [{ "Custodian Employee Code": "X1" }, /No current staff member/],
      [{ "Purchased On": "2027-01-01" }, /Purchased On/],
      [{ "Purchased On": "2021-07-15", "Warranty Until": "2020-01-01" }, /Warranty Until/],
      [{ "Purchase Cost": "12.345" }, /Purchase Cost/],
      [{ Vendor: "Unknown" }, /No vendor named/],
    ];
    for (const [over, re] of cases) expect(msgs(t({ ...BASE, ...over })), JSON.stringify(over)).toMatch(re);
    expect(msgs(t(BASE, BASE))).toMatch(/also on row 2/);
    expect(msgs(t({ ...BASE, "Asset Tag": "", "Serial No": "S1" }, { ...BASE, "Asset Tag": "", "Serial No": "s 1" }))).toMatch(/same category and serial number are on row 2/);
    expect(msgs(t({ ...BASE, "Asset Tag": "" }), ctx({ hasTagFormat: false }))).toMatch(/set the tag format/);
  });
  it("warns about rows a re-import can't recognise (no tag, no serial)", () => {
    expect(planAssetImport(t({ ...BASE, "Asset Tag": "" }), ctx()).counts.unrecognisable).toBe(1);
  });
  it("lookups, header and example", () => {
    expect(assetImportLookups(t(BASE, { ...BASE, "Asset Tag": "", "Serial No": "ab 1", "Custodian Employee Code": "t/1" }))).toEqual({ tags: ["LAB/PC/07"], serialKeys: ["AB1"], serialRaw: ["ab 1"], custodianCodes: ["T/1"] });
    expect(ASSET_IMPORT_EXAMPLE).toHaveLength(H.length);
    expect(planAssetImport([["Name"]], ctx()).fileProblem).toMatch(/Missing columns: Category, Location/);
  });
});

function roleCtx(roleKey: string, extra: Partial<AuthContext> = {}): AuthContext {
  const role = ROLES.find((r) => r.key === roleKey)!;
  const rows = role.grants.map(normalizeGrant).map((g) => ({ roleKey, isSystem: !!role.isSystem, permissionKey: g.key, scope: g.scope }));
  return { userId: "u", username: "u", displayName: "U", roleKeys: [roleKey], sessionId: "s", isSuperAdmin: roleKey === "SUPER_ADMIN", permissions: buildPermissionMap(rows), ...extra };
}
describe("who may import inventory (inventory.manage at ALL, never portal)", () => {
  for (const r of ROLES.filter((x) => !canManageInventory(roleCtx(x.key)))) {
    it(`${r.key}: refused before any database access`, async () => {
      const c = roleCtx(r.key);
      const f = { bytes: new Uint8Array(), fileName: "a.csv" };
      await expect(inventoryImportTemplate(c, "opening", "csv")).rejects.toThrow();
      await expect(previewOpeningStock(c, f)).rejects.toThrow();
      await expect(confirmOpeningStock(c, { digest: "0".repeat(64), ...f })).rejects.toThrow();
      await expect(previewAssetImport(c, f)).rejects.toThrow();
      await expect(confirmAssetImport(c, { digest: "0".repeat(64), ...f })).rejects.toThrow();
    });
  }
  it("importers are exactly the inventory managers; a portal account never", () => {
    expect(ROLES.filter((r) => canManageInventory(roleCtx(r.key))).map((r) => r.key).sort()).toEqual(["SCHOOL_ADMIN", "SUPER_ADMIN"]);
    expect(canManageInventory(roleCtx("SCHOOL_ADMIN", { portal: {} as never }))).toBe(false);
  });
});

describe("review 7F-M3 fixes", () => {
  it("L3: the opening reference is reserved — a manual receipt can't use it", async () => {
    const { receiveSchema: receiveStockSchema, RESERVED_OPENING_REFERENCE } = await import("@/modules/inventory/inventory.schemas");
    const { OPENING_REFERENCE } = await import("@/modules/inventory/inventory-import.rules");
    expect(RESERVED_OPENING_REFERENCE).toBe(OPENING_REFERENCE);
    const base = { itemId: "a1", locationId: "b1", quantity: "1", unitCost: "", vendorId: "", occurredOn: "2026-01-01" };
    expect(receiveStockSchema.safeParse({ ...base, reference: " opening STOCK (import) " }).success).toBe(false);
    expect(receiveStockSchema.safeParse({ ...base, reference: "PO 17" }).success).toBe(true);
  });
  it("M1: custodians are re-checked under the lock in the same statement", async () => {
    const src = (await import("node:fs")).readFileSync("src/modules/hr/hr.tx.ts", "utf8");
    const fn = src.slice(src.indexOf("export async function currentStaffByCodesTx"));
    expect(fn).toMatch(/AND deleted_at IS NULL AND employment_status = 'ACTIVE' ORDER BY id FOR SHARE/);
  });
});
