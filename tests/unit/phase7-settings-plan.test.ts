import { describe, expect, it } from "vitest";
import { canonical, isSnapshot, planRestore, snapshotOf, type SettingsRow } from "../e2e/phase7-settings-plan";

/** Security review L1 (2026-12-16): phase7.spec restores a setting only if it still holds the value the run set. */
const LIB = { loanRules: { STUDENT: { maxOpen: 2 } }, fines: { perDay: "2.00" } };
const before: SettingsRow = { currentAcademicSessionId: "s-real", features: { portal: { on: true } }, idFormats: { feeInvoice: "INV/{SEQ:5}" } };
const switched: SettingsRow = {
  currentAcademicSessionId: "s-e2e",
  features: { portal: { on: true }, library: LIB, certificates: { tcRequiresClearance: false } },
  idFormats: { feeInvoice: "INV/{SEQ:5}", certBonafide: "BX/{SEQ:4}", certTransfer: "TX/{SEQ:4}" },
};

describe("phase7 settings restore plan", () => {
  it("restores every untouched setting exactly, removing keys the run added", () => {
    const plan = planRestore(snapshotOf(before, switched), switched);
    expect(plan.skipped).toEqual([]);
    expect(plan.row).toEqual(before);
  });

  it("leaves a setting someone changed since the switch alone and restores the rest", () => {
    const later: SettingsRow = { ...switched, currentAcademicSessionId: "s-admin-choice", idFormats: { ...(switched.idFormats as object), certBonafide: "OFFICE/{SEQ:4}" } };
    const plan = planRestore(snapshotOf(before, switched), later);
    expect(plan.skipped.sort()).toEqual(["certBonafide", "currentSession"]);
    expect(plan.row.currentAcademicSessionId).toBe("s-admin-choice");
    expect((plan.row.idFormats as Record<string, unknown>).certBonafide).toBe("OFFICE/{SEQ:4}");
    expect((plan.row.idFormats as Record<string, unknown>).certTransfer).toBeUndefined();
    expect((plan.row.features as Record<string, unknown>).library).toBeUndefined();
  });

  it("a stale snapshot whose settings were all changed since writes nothing back", () => {
    const changed: SettingsRow = { currentAcademicSessionId: "s-2026-27", features: { library: { other: 1 } }, idFormats: {} };
    const plan = planRestore(snapshotOf(before, switched), changed);
    expect(plan.restored).toEqual([]);
    expect(plan.row.currentAcademicSessionId).toBe("s-2026-27");
  });

  it("restores a previous value (not only removal) and compares jsonb values regardless of key order", () => {
    const b: SettingsRow = { ...before, features: { library: { fines: { perDay: "1.00" } }, certificates: { tcRequiresClearance: true, x: 1 } } };
    const snap = snapshotOf(b, switched);
    const reordered: SettingsRow = { ...switched, features: { certificates: { tcRequiresClearance: false }, library: { fines: { perDay: "2.00" }, loanRules: { STUDENT: { maxOpen: 2 } } } } };
    const plan = planRestore(snap, reordered);
    expect(plan.skipped).toEqual([]);
    expect((plan.row.features as Record<string, unknown>).library).toEqual({ fines: { perDay: "1.00" } });
    expect((plan.row.features as Record<string, unknown>).certificates).toEqual({ tcRequiresClearance: true });
    expect(canonical({ b: 1, a: [1, { d: 2, c: 3 }] })).toBe(canonical({ a: [1, { c: 3, d: 2 }], b: 1 }));
  });

  it("refuses an old-format or malformed snapshot", () => {
    expect(isSnapshot({ currentAcademicSessionId: null, features: {}, idFormats: {} })).toBe(false);
    expect(isSnapshot(null)).toBe(false);
    expect(isSnapshot(snapshotOf(before, switched))).toBe(true);
  });
});
