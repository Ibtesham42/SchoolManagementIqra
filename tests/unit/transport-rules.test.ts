import { describe, expect, it } from "vitest";
import {
  billableInstallmentIds,
  canonicalLicence,
  canonicalRegistration,
  canonicalRouteCode,
  daysBetween,
  directionsOf,
  expiryState,
  fareFor,
  fullDirections,
  maskLicence,
  nameKeyOf,
  reachedThreshold,
  seatCapProblem,
  seatLimit,
  seatsTaken,
} from "@/modules/transport/transport-rules";
import { readTransportSettings } from "@/modules/settings/settings.schemas";

describe("canonical identifiers", () => {
  it.each([
    ["ka-01 ab 1234", "KA01AB1234"],
    ["KA.01.AB.1234", "KA01AB1234"],
    ["22 BH 1234 AA", "22BH1234AA"],
    ["dl1c/1234", "DL1C1234"],
    ["  mh12de1433 ", "MH12DE1433"],
  ])("registration %s → %s", (input, out) => expect(canonicalRegistration(input)).toBe(out));
  it.each(["", "  ", "AB1", "KA01AB1234XXXXXX", "KA01 AB 12#4", "कर01"])("registration %j is refused", (input) => expect(canonicalRegistration(input)).toBeNull());
  it("two spellings of one plate collide (the live unique index sees the same value)", () => {
    expect(canonicalRegistration("KA 01 AB 1234")).toBe(canonicalRegistration("ka01-ab-1234"));
  });
  it.each([
    ["KA01 20110012345", "KA0120110012345"],
    ["mh-14-2015-0001234", "MH1420150001234"],
  ])("licence %s → %s", (input, out) => expect(canonicalLicence(input)).toBe(out));
  it.each(["", "AB12", "X".repeat(21), "KA01#2011"])("licence %j is refused", (input) => expect(canonicalLicence(input)).toBeNull());
  it("licence masking keeps the last 4 only", () => {
    expect(maskLicence("KA0120110012345")).toBe("••••••••2345");
    expect(maskLicence("ABCDEF")).toBe("••CDEF");
    expect(maskLicence("ABCD")).toBe("••••");
    expect(maskLicence("KA0120110012345")).not.toContain("KA01");
  });
  it("route codes and name keys", () => {
    expect(canonicalRouteCode(" r 1 ")).toBe("R1");
    expect(canonicalRouteCode("North-2")).toBe("NORTH-2");
    expect(canonicalRouteCode("-1")).toBeNull();
    expect(canonicalRouteCode("")).toBeNull();
    expect(nameKeyOf("  Zone   A ")).toBe("zone a");
  });
});

describe("expiry state and alert thresholds (O7)", () => {
  const today = "2026-12-06";
  it.each([
    [null, "NO_EXPIRY", null],
    ["2027-03-01", "VALID", 85],
    ["2027-01-05", "EXPIRING", 30],
    ["2027-01-06", "VALID", 31],
    ["2026-12-13", "EXPIRING", 7],
    ["2026-12-06", "EXPIRING", 0],
    ["2026-12-05", "EXPIRED", -1],
  ] as const)("expires %s → %s (%s days left)", (expiresOn, state, daysLeft) => {
    expect(expiryState(expiresOn, today)).toEqual({ state, daysLeft });
  });
  it.each([
    [85, null],
    [31, null],
    [30, 30],
    [8, 30],
    [7, 7],
    [1, 7],
    [0, 0],
    [-3, 0],
    [null, null],
  ] as const)("%s days left → threshold %s", (daysLeft, t) => expect(reachedThreshold(daysLeft)).toBe(t));
  it("custom thresholds (any order)", () => {
    expect(reachedThreshold(10, [15, 3])).toBe(15);
    expect(reachedThreshold(2, [3, 15])).toBe(3);
    expect(expiryState("2026-12-20", today, [15, 3]).state).toBe("EXPIRING");
    expect(expiryState("2026-12-22", today, [15, 3]).state).toBe("VALID");
  });
  it("calendar days, not time zones", () => {
    expect(daysBetween("2026-12-31", "2027-01-01")).toBe(1);
    expect(daysBetween("2027-03-01", "2027-02-28")).toBe(-1);
    expect(daysBetween("2028-02-28", "2028-03-01")).toBe(2);
    expect(() => daysBetween("06-12-2026", "2026-12-06")).toThrow();
  });
});

describe("fares (O3)", () => {
  it("BOTH = slab amount; one way = one-way amount, or the amount when none is set", () => {
    const slab = { amount: "1200.00", oneWayAmount: "700.50" };
    expect(fareFor("BOTH", slab).toFixed(2)).toBe("1200.00");
    expect(fareFor("PICKUP", slab).toFixed(2)).toBe("700.50");
    expect(fareFor("DROP", slab).toFixed(2)).toBe("700.50");
    expect(fareFor("DROP", { amount: "900", oneWayAmount: null }).toFixed(2)).toBe("900.00");
    expect(fareFor("BOTH", { amount: "0", oneWayAmount: null }).toFixed(2)).toBe("0.00");
  });
});

describe("billable installments (O4: due date inside the window, not yet invoiced, no proration)", () => {
  const inst = [
    { id: "apr", dueOn: "2026-04-10", invoiced: true },
    { id: "jul", dueOn: "2026-07-10", invoiced: false },
    { id: "oct", dueOn: "2026-10-10", invoiced: false },
    { id: "jan", dueOn: "2027-01-10", invoiced: false },
  ];
  const sessionEnd = "2027-03-31";
  it("whole session: every un-invoiced installment", () => {
    expect(billableInstallmentIds(inst, { startOn: "2026-04-01", endOn: null }, sessionEnd)).toEqual(["jul", "oct", "jan"]);
  });
  it("the due date itself is inside the window at both ends (inclusive)", () => {
    expect(billableInstallmentIds(inst, { startOn: "2026-07-10", endOn: "2026-10-10" }, sessionEnd)).toEqual(["jul", "oct"]);
  });
  it("a start the day after a due date skips that installment", () => {
    expect(billableInstallmentIds(inst, { startOn: "2026-07-11", endOn: null }, sessionEnd)).toEqual(["oct", "jan"]);
  });
  it("an end the day before a due date drops that installment", () => {
    expect(billableInstallmentIds(inst, { startOn: "2026-04-01", endOn: "2027-01-09" }, sessionEnd)).toEqual(["jul", "oct"]);
  });
  it("invoiced installments are never billed again, even inside the window", () => {
    expect(billableInstallmentIds(inst, { startOn: "2026-04-01", endOn: "2026-05-01" }, sessionEnd)).toEqual([]);
  });
  it("end before start bills nothing", () => {
    expect(billableInstallmentIds(inst, { startOn: "2026-10-01", endOn: "2026-09-30" }, sessionEnd)).toEqual([]);
  });
  it("same-day start and end on a due date bills that one installment", () => {
    expect(billableInstallmentIds(inst, { startOn: "2026-10-10", endOn: "2026-10-10" }, sessionEnd)).toEqual(["oct"]);
  });
});

describe("seats per direction (O6)", () => {
  it("BOTH occupies both directions; one-way occupies one", () => {
    expect(directionsOf("BOTH")).toEqual(["PICKUP", "DROP"]);
    expect(directionsOf("DROP")).toEqual(["DROP"]);
    expect(seatsTaken([{ mode: "BOTH" }, { mode: "PICKUP" }, { mode: "PICKUP" }, { mode: "DROP" }])).toEqual({ PICKUP: 3, DROP: 2 });
  });
  it("limit = vehicle seats or a lower cap; no vehicle = no seats", () => {
    expect(seatLimit(40, null)).toBe(40);
    expect(seatLimit(40, 30)).toBe(30);
    expect(seatLimit(40, 50)).toBe(40);
    expect(seatLimit(null, 30)).toBe(0);
    expect(seatCapProblem(50, 40)).toMatch(/can't be more than the vehicle's 40 seats/);
    expect(seatCapProblem(40, 40)).toBeNull();
    expect(seatCapProblem(null, 40)).toBeNull();
  });
  it("a full direction blocks only modes that use it", () => {
    const taken = { PICKUP: 40, DROP: 39 };
    expect(fullDirections(40, taken, "PICKUP")).toEqual(["PICKUP"]);
    expect(fullDirections(40, taken, "DROP")).toEqual([]);
    expect(fullDirections(40, taken, "BOTH")).toEqual(["PICKUP"]);
    expect(fullDirections(0, { PICKUP: 0, DROP: 0 }, "DROP")).toEqual(["DROP"]);
  });
});

describe("transport settings block (features.transport)", () => {
  it("missing or invalid → defaults (no mandatory types; 30 / 7 / 0)", () => {
    expect(readTransportSettings(null)).toEqual({ mandatoryDocTypes: [], alertDays: [30, 7, 0] });
    expect(readTransportSettings({ transport: { alertDays: [-1] } })).toEqual({ mandatoryDocTypes: [], alertDays: [30, 7, 0] });
    expect(readTransportSettings({ transport: { mandatoryDocTypes: ["OTHER"] } }).mandatoryDocTypes).toEqual([]);
    expect(readTransportSettings({ transport: { alertDays: [7, 7] } }).alertDays).toEqual([30, 7, 0]);
  });
  it("school values are kept", () => {
    expect(readTransportSettings({ portal: {}, transport: { mandatoryDocTypes: ["INSURANCE", "FITNESS"], alertDays: [15, 0] } })).toEqual({ mandatoryDocTypes: ["INSURANCE", "FITNESS"], alertDays: [15, 0] });
  });
});
