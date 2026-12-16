import { describe, expect, it } from "vitest";
import {
  adjustmentDelta,
  applyDelta,
  assetStatusProblem,
  canonicalAssetTag,
  disposalDecisionProblem,
  isLowStock,
  lockOrder,
  nameKey,
  reversalProblem,
  signedDelta,
} from "@/modules/inventory/stock-rules";

describe("stock rules", () => {
  it("sign by kind mirrors the database CHECK", () => {
    expect(signedDelta("RECEIPT", 5)).toBe(5);
    expect(signedDelta("ISSUE", 5)).toBe(-5);
    expect(signedDelta("TRANSFER_OUT", 2)).toBe(-2);
    expect(signedDelta("TRANSFER_IN", 2)).toBe(2);
    expect(signedDelta("WRITE_OFF", 1)).toBe(-1);
    expect(signedDelta("ADJUSTMENT", -3)).toBe(-3);
    expect(() => signedDelta("ISSUE", -1)).toThrow();
    expect(() => signedDelta("RECEIPT", 0)).toThrow();
    expect(() => signedDelta("RECEIPT", 1.5)).toThrow();
  });
  it("never below zero", () => {
    expect(applyDelta(10, -10)).toEqual({ next: 0 });
    expect(applyDelta(3, -4, "boxes")).toEqual({ problem: "Only 3 boxes in stock here." });
  });
  it("count adjustments", () => {
    expect(adjustmentDelta(10, 7)).toBe(-3);
    expect(adjustmentDelta(10, 12)).toBe(2);
    expect(adjustmentDelta(4, 4)).toBeNull();
    expect(() => adjustmentDelta(4, -1)).toThrow();
  });
  it("reversal: never of a reversal, never twice", () => {
    expect(reversalProblem({ kind: "ISSUE", reversedById: null })).toBeNull();
    expect(reversalProblem({ kind: "REVERSAL", reversedById: null })).toMatch(/can't itself/);
    expect(reversalProblem({ kind: "RECEIPT", reversedById: "m2" })).toMatch(/already/);
  });
  it("lock order is (item, location)", () => {
    expect(lockOrder([{ itemId: "b", locationId: "a" }, { itemId: "a", locationId: "z" }, { itemId: "a", locationId: "c" }])).toEqual([
      { itemId: "a", locationId: "c" },
      { itemId: "a", locationId: "z" },
      { itemId: "b", locationId: "a" },
    ]);
  });
  it("low stock and name keys", () => {
    expect(isLowStock(5, 5)).toBe(true);
    expect(isLowStock(6, 5)).toBe(false);
    expect(isLowStock(0, null)).toBe(false);
    expect(nameKey("  A4   Paper ")).toBe("a4 paper");
  });
});

describe("asset rules", () => {
  it("status changes: disposal only by approval; disposed is final", () => {
    expect(assetStatusProblem("IN_STORE", "IN_USE")).toBeNull();
    expect(assetStatusProblem("IN_USE", "DISPOSED")).toMatch(/approval/);
    expect(assetStatusProblem("DISPOSED", "IN_STORE")).toMatch(/can't change/);
    expect(assetStatusProblem("LOST", "LOST")).toMatch(/already/);
  });
  it("disposal maker-checker", () => {
    expect(disposalDecisionProblem("u1", "u1")).toMatch(/other than/);
    expect(disposalDecisionProblem("u1", "u2")).toBeNull();
    expect(disposalDecisionProblem(null, "u2")).toMatch(/no longer on record/);
  });
  it("legacy tags canonicalised", () => {
    expect(canonicalAssetTag(" ast/2019-07 ")).toBe("AST/2019-07");
    expect(canonicalAssetTag("bad tag")).toBeNull();
    expect(canonicalAssetTag("")).toBeNull();
  });
});
