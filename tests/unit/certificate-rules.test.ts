import { describe, expect, it } from "vitest";
import {
  allowedActions,
  activeOnlyProblem,
  canTransition,
  CERT_FIELDS_SCHEMA,
  certificateFormatProblem,
  clearanceProblem,
  hasClearanceIssues,
  makerCheckerProblem,
  tcStatusProblem,
} from "@/modules/certificates/certificate-rules";

const sample = { code: "DEMO", longestSession: "2026-27" };
const clear = { feesOutstanding: null, hasFeeDues: false, openLoans: 0, libraryFinesDue: 0, liveTransport: false };

describe("certificate number formats", () => {
  it("accepts the documented tokens", () => {
    for (const f of ["TC/{YYYY}/{SEQ:4}", "{CODE}-BC-{SESSION}-{SEQ:3}", "CC{YY}{SEQ}"]) expect(certificateFormatProblem(f, sample)).toBeNull();
  });
  it("refuses missing / double {SEQ}, unknown tokens, CLASS, bad braces, too long, CODE without a short code", () => {
    expect(certificateFormatProblem("TC-2026", sample)).toMatch(/exactly one/);
    expect(certificateFormatProblem("{SEQ}{SEQ}", sample)).toMatch(/exactly one/);
    expect(certificateFormatProblem("{CLASS}-{SEQ}", sample)).toMatch(/can't be used/);
    expect(certificateFormatProblem("{YYYY:2}-{SEQ}", sample)).toMatch(/braces|tokens/);
    expect(certificateFormatProblem("TC-{SEQ:9}", sample)).toMatch(/8 digits/);
    expect(certificateFormatProblem("A-VERY-LONG-PREFIX-FOR-TC-NUMBERS-{SESSION}-{SEQ:6}", sample)).toMatch(/40 characters/);
    expect(certificateFormatProblem("{CODE}-{SEQ}", { code: null, longestSession: "2026-27" })).toMatch(/short code/);
    expect(certificateFormatProblem("TC<{SEQ}>", sample)).toMatch(/letters, digits/);
  });
});

describe("entered fields are whitelisted per type", () => {
  it("bonafide: purpose only", () => {
    expect(CERT_FIELDS_SCHEMA.BONAFIDE.parse({ purpose: " Bank account " })).toEqual({ purpose: "Bank account" });
    expect(CERT_FIELDS_SCHEMA.BONAFIDE.safeParse({ purpose: "Bank", aadhaar: "x" }).success).toBe(false);
    expect(CERT_FIELDS_SCHEMA.BONAFIDE.safeParse({ purpose: "" }).success).toBe(false);
  });
  it("character: conduct required, remarks optional", () => {
    expect(CERT_FIELDS_SCHEMA.CHARACTER.parse({ conduct: "Good", remarks: "" })).toEqual({ conduct: "Good", remarks: null });
    expect(CERT_FIELDS_SCHEMA.CHARACTER.safeParse({ remarks: "x" }).success).toBe(false);
  });
  it("transfer: reason + conduct required; numbers coerced; present ≤ working days; unknown keys refused", () => {
    const ok = CERT_FIELDS_SCHEMA.TRANSFER.parse({ reasonForLeaving: "Family relocation", conduct: "Good", workingDays: "220", daysPresent: "201", applicationDate: "2027-03-01" });
    expect(ok).toMatchObject({ workingDays: 220, daysPresent: 201, qualifiedForPromotion: "NOT_APPLICABLE", lastClassPassed: null, applicationDate: "2027-03-01" });
    expect(CERT_FIELDS_SCHEMA.TRANSFER.safeParse({ reasonForLeaving: "Moving", conduct: "Good", workingDays: 100, daysPresent: 101 }).success).toBe(false);
    expect(CERT_FIELDS_SCHEMA.TRANSFER.safeParse({ reasonForLeaving: "Moving", conduct: "Good", applicationDate: "01/03/2027" }).success).toBe(false);
    expect(CERT_FIELDS_SCHEMA.TRANSFER.safeParse({ reasonForLeaving: "Moving", conduct: "Good", fee: "0" }).success).toBe(false);
  });
});

describe("lifecycle", () => {
  it("DRAFT → ISSUING → ISSUED → CANCELLED only", () => {
    expect(canTransition("DRAFT", "ISSUING")).toBe(true);
    expect(canTransition("ISSUING", "ISSUED")).toBe(true);
    expect(canTransition("ISSUED", "CANCELLED")).toBe(true);
    for (const [a, b] of [["DRAFT", "ISSUED"], ["DRAFT", "CANCELLED"], ["ISSUING", "CANCELLED"], ["CANCELLED", "ISSUED"], ["ISSUED", "DRAFT"]] as const) expect(canTransition(a, b)).toBe(false);
  });
  it("actions by status", () => {
    expect(allowedActions("DRAFT", "ORIGINAL")).toEqual(["edit", "discard", "issue"]);
    expect(allowedActions("ISSUING", "ORIGINAL")).toEqual(["finish"]);
    expect(allowedActions("ISSUED", "DUPLICATE")).toEqual(["download", "cancel", "duplicate"]);
    expect(allowedActions("CANCELLED", "ORIGINAL")).toEqual(["download"]);
  });
  it("TC needs a leaving status; bonafide / character need an active student", () => {
    expect(tcStatusProblem("ACTIVE")).toMatch(/leaving/);
    for (const s of ["TRANSFERRED", "WITHDRAWN", "GRADUATED"]) expect(tcStatusProblem(s)).toBeNull();
    expect(activeOnlyProblem("BONAFIDE", "ACTIVE")).toBeNull();
    expect(activeOnlyProblem("BONAFIDE", "WITHDRAWN")).toMatch(/current students/);
    expect(activeOnlyProblem("CHARACTER", "WITHDRAWN")).toBeNull();
    expect(activeOnlyProblem("TRANSFER", "ACTIVE")).toMatch(/leaving/);
  });
  it("TC maker ≠ checker; other types may be prepared and issued by one person", () => {
    expect(makerCheckerProblem("TRANSFER", "u1", "u1")).toMatch(/someone other/);
    expect(makerCheckerProblem("TRANSFER", "u1", "u2")).toBeNull();
    expect(makerCheckerProblem("BONAFIDE", "u1", "u1")).toBeNull();
  });
});

describe("TC clearance (O22: warn, never block by default)", () => {
  it("no issues → nothing to acknowledge", () => {
    expect(hasClearanceIssues(clear)).toBe(false);
    expect(clearanceProblem(clear, { requiresClearance: true, acknowledged: false })).toBeNull();
  });
  it("issues → acknowledgement required; tcRequiresClearance blocks even when acknowledged", () => {
    for (const c of [{ ...clear, hasFeeDues: true }, { ...clear, openLoans: 1 }, { ...clear, libraryFinesDue: 2 }, { ...clear, liveTransport: true }]) {
      expect(clearanceProblem(c, { requiresClearance: false, acknowledged: false })).toMatch(/acknowledgement/);
      expect(clearanceProblem(c, { requiresClearance: false, acknowledged: true })).toBeNull();
      expect(clearanceProblem(c, { requiresClearance: true, acknowledged: true })).toMatch(/requires clearance/);
    }
  });
});
