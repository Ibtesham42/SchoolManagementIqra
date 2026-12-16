import { describe, expect, it } from "vitest";
import { ForbiddenError } from "@/lib/errors";
import { buildPermissionMap, type AuthContext } from "@/lib/rbac/authorize";
import { normalizeGrant, ROLES } from "@/lib/rbac/catalog";
import {
  closeMaintenance,
  createAsset,
  decideDisposal,
  getAsset,
  getAssetTagFormat,
  listAssets,
  listMaintenanceDue,
  listPendingDisposals,
  moveAsset,
  openMaintenance,
  proposeDisposal,
  setAssetStatus,
  updateAssetTagFormat,
} from "@/modules/inventory/assets.service";
import { canApproveDisposals, canManageInventory, canReadInventory } from "@/modules/inventory/inventory.policy";
import { adjustSchema, assetStatusSchema, createAssetSchema, createItemSchema, issueStockSchema, receiveSchema, transferSchema } from "@/modules/inventory/inventory.schemas";
import { createInventoryCategory, createInventoryItem, listMasters, removeInventoryItem, setMasterActive } from "@/modules/inventory/setup.service";
import { adjustStock, inventoryFormOptions, issueStock, listStock, receiveStock, reverseMovement, stockCard, transferStock, writeOffStock } from "@/modules/inventory/stock.service";

/** Phase 7D — inventory permission gates over every seeded role (refused before any database access) and inputs. */
function roleCtx(roleKey: string, extra: Partial<AuthContext> = {}): AuthContext {
  const role = ROLES.find((r) => r.key === roleKey)!;
  const rows = role.grants.map(normalizeGrant).map((g) => ({ roleKey, isSystem: !!role.isSystem, permissionKey: g.key, scope: g.scope }));
  return { userId: "u", username: "u", displayName: "U", roleKeys: [roleKey], sessionId: "s", isSuperAdmin: roleKey === "SUPER_ADMIN", permissions: buildPermissionMap(rows), ...extra };
}

const READERS = ["SUPER_ADMIN", "SCHOOL_ADMIN", "PRINCIPAL", "VICE_PRINCIPAL"];
const MANAGERS = ["SUPER_ADMIN", "SCHOOL_ADMIN"];
const APPROVERS = ["SUPER_ADMIN", "PRINCIPAL"];
const day = "2026-12-01";

describe("inventory roles (O18, O35)", () => {
  it.each(ROLES.map((r) => r.key))("%s", (key) => {
    const c = roleCtx(key);
    expect(canReadInventory(c)).toBe(READERS.includes(key));
    expect(canManageInventory(c)).toBe(MANAGERS.includes(key));
    expect(canApproveDisposals(c)).toBe(APPROVERS.includes(key));
  });

  it("a portal account never reads, manages or approves, whatever it holds", () => {
    const c = roleCtx("SUPER_ADMIN", { portal: { kind: "PARENT", guardianId: "g" } as unknown as AuthContext["portal"] });
    expect(canReadInventory(c)).toBe(false);
    expect(canManageInventory(c)).toBe(false);
    expect(canApproveDisposals(c)).toBe(false);
  });

  it("refuses non-readers before touching the database", async () => {
    for (const key of ROLES.map((r) => r.key).filter((k) => !READERS.includes(k))) {
      const c = roleCtx(key);
      await expect(listStock(c, { q: "", low: "", page: 1 })).rejects.toBeInstanceOf(ForbiddenError);
      await expect(stockCard(c, "x")).rejects.toBeInstanceOf(ForbiddenError);
      await expect(listMasters(c)).rejects.toBeInstanceOf(ForbiddenError);
      await expect(listAssets(c, { q: "", status: "", page: 1 })).rejects.toBeInstanceOf(ForbiddenError);
      await expect(getAsset(c, "x")).rejects.toBeInstanceOf(ForbiddenError);
      await expect(getAssetTagFormat(c)).rejects.toBeInstanceOf(ForbiddenError);
      await expect(listPendingDisposals(c)).rejects.toBeInstanceOf(ForbiddenError);
      await expect(listMaintenanceDue(c)).rejects.toBeInstanceOf(ForbiddenError);
    }
  });

  it("refuses every write to non-managers (readers and approvers included)", async () => {
    for (const key of ROLES.map((r) => r.key).filter((k) => !MANAGERS.includes(k))) {
      const c = roleCtx(key);
      await expect(inventoryFormOptions(c)).rejects.toBeInstanceOf(ForbiddenError);
      await expect(createInventoryCategory(c, { name: "Stationery", kind: "CONSUMABLE" })).rejects.toBeInstanceOf(ForbiddenError);
      await expect(setMasterActive(c, { kind: "vendor", id: "x", active: false })).rejects.toBeInstanceOf(ForbiddenError);
      await expect(createInventoryItem(c, { categoryId: "x", name: "Chalk", unit: "box", reorderLevel: null })).rejects.toBeInstanceOf(ForbiddenError);
      await expect(removeInventoryItem(c, "x")).rejects.toBeInstanceOf(ForbiddenError);
      await expect(receiveStock(c, { itemId: "x", locationId: "y", quantity: 1, unitCost: null, vendorId: null, reference: null, occurredOn: day })).rejects.toBeInstanceOf(ForbiddenError);
      await expect(issueStock(c, { itemId: "x", locationId: "y", quantity: 1, employeeId: null, issuedToText: "Lab", reference: null, occurredOn: day })).rejects.toBeInstanceOf(ForbiddenError);
      await expect(transferStock(c, { itemId: "x", fromLocationId: "a", toLocationId: "b", quantity: 1, occurredOn: day })).rejects.toBeInstanceOf(ForbiddenError);
      await expect(adjustStock(c, { itemId: "x", locationId: "y", counted: 1, reason: "count", occurredOn: day })).rejects.toBeInstanceOf(ForbiddenError);
      await expect(writeOffStock(c, { itemId: "x", locationId: "y", quantity: 1, reason: "broken", occurredOn: day })).rejects.toBeInstanceOf(ForbiddenError);
      await expect(reverseMovement(c, { movementId: "x", reason: "typo" })).rejects.toBeInstanceOf(ForbiddenError);
      await expect(updateAssetTagFormat(c, { assetTag: "AST-{SEQ:5}" })).rejects.toBeInstanceOf(ForbiddenError);
      await expect(
        createAsset(c, { categoryId: "x", name: "PC", makeModel: null, serialNo: null, purchasedOn: null, purchaseCost: null, vendorId: null, warrantyUntil: null, locationId: "y", custodianEmployeeId: null, legacyTag: null }),
      ).rejects.toBeInstanceOf(ForbiddenError);
      await expect(moveAsset(c, { id: "x", version: 0, locationId: "y", custodianEmployeeId: null, occurredOn: day, note: null })).rejects.toBeInstanceOf(ForbiddenError);
      await expect(setAssetStatus(c, { id: "x", version: 0, status: "LOST", occurredOn: day, note: null })).rejects.toBeInstanceOf(ForbiddenError);
      await expect(openMaintenance(c, { assetId: "x", kind: "REPAIR", openedOn: day, vendorId: null, cost: null, description: "fan", nextDueOn: null })).rejects.toBeInstanceOf(ForbiddenError);
      await expect(closeMaintenance(c, { id: "x", version: 0, closedOn: day, cost: null, nextDueOn: null })).rejects.toBeInstanceOf(ForbiddenError);
      await expect(proposeDisposal(c, { assetId: "x", method: "SCRAPPED", reason: "old", amountRecovered: null })).rejects.toBeInstanceOf(ForbiddenError);
    }
  });

  it("only approvers decide disposals (the store keeper can't approve their own)", async () => {
    for (const key of ROLES.map((r) => r.key).filter((k) => !APPROVERS.includes(k))) {
      await expect(decideDisposal(roleCtx(key), { id: "x", version: 0, decision: "APPROVE", note: null })).rejects.toBeInstanceOf(ForbiddenError);
    }
  });
});

describe("inventory inputs", () => {
  it("quantities are positive whole numbers; reorder level empty → null", () => {
    expect(receiveSchema.safeParse({ itemId: "i", locationId: "l", quantity: "0", occurredOn: day }).success).toBe(false);
    expect(receiveSchema.safeParse({ itemId: "i", locationId: "l", quantity: "2.5", occurredOn: day }).success).toBe(false);
    expect(receiveSchema.safeParse({ itemId: "i", locationId: "l", quantity: "5", occurredOn: day }).success).toBe(true);
    const it1 = createItemSchema.safeParse({ categoryId: "c", name: "Chalk", unit: "box", reorderLevel: "" });
    expect(it1.success && it1.data.reorderLevel).toBe(null);
    const it2 = createItemSchema.safeParse({ categoryId: "c", name: "Chalk", unit: "box", reorderLevel: "0" });
    expect(it2.success && it2.data.reorderLevel).toBe(0);
  });

  it("strict: unknown keys refused", () => {
    expect(adjustSchema.safeParse({ itemId: "i", locationId: "l", counted: "3", reason: "count", occurredOn: day, extra: "1" }).success).toBe(false);
  });

  it("an issue names a recipient; a transfer needs two different locations", () => {
    expect(issueStockSchema.safeParse({ itemId: "i", locationId: "l", quantity: "1", employeeId: "", issuedToText: "", occurredOn: day }).success).toBe(false);
    expect(issueStockSchema.safeParse({ itemId: "i", locationId: "l", quantity: "1", employeeId: "", issuedToText: "Class 7B", occurredOn: day }).success).toBe(true);
    expect(transferSchema.safeParse({ itemId: "i", fromLocationId: "a", toLocationId: "a", quantity: "1", occurredOn: day }).success).toBe(false);
  });

  it("DISPOSED is reached only through an approved disposal", () => {
    expect(assetStatusSchema.safeParse({ id: "a", version: "0", status: "DISPOSED", occurredOn: day }).success).toBe(false);
  });

  it("asset cost is money with at most two decimals", () => {
    const base = { categoryId: "c", name: "PC", locationId: "l" };
    expect(createAssetSchema.safeParse({ ...base, purchaseCost: "45000.50" }).success).toBe(true);
    expect(createAssetSchema.safeParse({ ...base, purchaseCost: "1.234" }).success).toBe(false);
  });
});
