import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { verifyAddress } from "@/lib/public-url";
import { resetLocalLimiterForTests, RULES } from "@/lib/rate-limit";
import { TtlCache } from "@/lib/ttl-cache";
import { generateVerificationCode, formatVerificationCode } from "@/lib/verification-code";
import { toPublicCertificateFacts } from "@/modules/certificates/certificates.public";
import { verifyCodeSchema } from "@/modules/verification/verification.schemas";
import { clearVerifyCacheForTests, verifyCacheKey, verifyPublicCode, type VerifyDeps } from "@/modules/verification/verification.service";

/** Phase 8A-M1 — public /verify (ADR-052, KI-037). */

const ISSUED_AT = new Date("2026-12-10T20:30:00Z"); // 11 Dec in Asia/Kolkata
function deps(over: Partial<VerifyDeps> = {}) {
  const d = {
    findDocument: vi.fn<VerifyDeps["findDocument"]>(async () => ({ id: "doc1", type: "CERTIFICATE", generatedAt: ISSUED_AT, revokedAt: null })),
    certificateFacts: vi.fn<VerifyDeps["certificateFacts"]>(async () => ({ type: "BONAFIDE", serialNo: "B/0007", duplicate: false })),
    schoolProfile: vi.fn(async () => ({ name: "Demo Public School", timezone: "Asia/Kolkata" })),
    dbLimit: vi.fn(async () => true),
    now: () => 1_000_000,
    ...over,
  };
  return d;
}
const code = () => formatVerificationCode(generateVerificationCode());

beforeEach(() => {
  resetLocalLimiterForTests();
  clearVerifyCacheForTests();
});

describe("verifyPublicCode", () => {
  it("valid certificate: type, serial, school-zone date and issuer only — no ids or personal fields", async () => {
    const d = deps();
    const out = await verifyPublicCode(code(), "ip1", d);
    expect(out).toEqual({ status: "valid", kind: "CERTIFICATE", certificate: { type: "BONAFIDE", serialNo: "B/0007", duplicate: false }, issuedOn: "2026-12-11", issuer: "Demo Public School" });
    expect(JSON.stringify(out)).not.toContain("doc1");
  });

  it("a malformed code is answered without any database work", async () => {
    const d = deps();
    expect(await verifyPublicCode("not-a-code", "ip1", d)).toEqual({ status: "invalid" });
    expect(await verifyPublicCode("x".repeat(500), "ip1", d)).toEqual({ status: "invalid" });
    expect(d.dbLimit).not.toHaveBeenCalled();
    expect(d.findDocument).not.toHaveBeenCalled();
  });

  it("revoked, not found and a non-ISSUED certificate never report as valid", async () => {
    expect(await verifyPublicCode(code(), "ip1", deps({ findDocument: async () => ({ id: "d", type: "CERTIFICATE", generatedAt: ISSUED_AT, revokedAt: new Date() }) }))).toEqual({ status: "revoked" });
    expect(await verifyPublicCode(code(), "ip1", deps({ findDocument: async () => null }))).toEqual({ status: "not_found" });
    expect(await verifyPublicCode(code(), "ip1", deps({ certificateFacts: async () => null }))).toEqual({ status: "not_found" });
  });

  it("a non-certificate document answers without certificate facts", async () => {
    const d = deps({ findDocument: async () => ({ id: "r", type: "RECEIPT", generatedAt: ISSUED_AT, revokedAt: null }) });
    const out = await verifyPublicCode(code(), "ip1", d);
    expect(out).toMatchObject({ status: "valid", kind: "RECEIPT", certificate: null });
    expect(d.certificateFacts).not.toHaveBeenCalled();
  });

  it("answers (also not-found) are cached: a repeat check of the same code does no database work", async () => {
    const c = code();
    const d = deps({ findDocument: vi.fn(async () => null) });
    await verifyPublicCode(c, "ip1", d);
    await verifyPublicCode(c.toLowerCase().replace(/-/g, " "), "ip2", d); // same code, other spelling and caller
    expect(d.findDocument).toHaveBeenCalledTimes(1);
    expect(d.dbLimit).toHaveBeenCalledTimes(1);
  });

  it("the cache expires after its lifetime", async () => {
    const c = code();
    let t = 1_000_000;
    const d = deps({ now: () => t });
    await verifyPublicCode(c, "ip1", d);
    t += 5 * 60 * 1000 + 1;
    await verifyPublicCode(c, "ip1", d);
    expect(d.findDocument).toHaveBeenCalledTimes(2);
  });

  it("the in-process per-IP limit stops a caller before the database; another caller is unaffected", async () => {
    const d = deps();
    for (let i = 0; i < RULES.verifyPerIpLocal.limit; i++) await verifyPublicCode(code(), "ipA", d);
    const calls = vi.mocked(d.findDocument).mock.calls.length;
    expect(await verifyPublicCode(code(), "ipA", d)).toEqual({ status: "rate_limited" });
    expect(vi.mocked(d.findDocument).mock.calls.length).toBe(calls);
    expect((await verifyPublicCode(code(), "ipB", d)).status).toBe("valid");
  });

  it("the database limit (cache misses only) refuses without a lookup", async () => {
    const d = deps({ dbLimit: async () => false });
    expect(await verifyPublicCode(code(), "ip1", d)).toEqual({ status: "rate_limited" });
    expect(d.findDocument).not.toHaveBeenCalled();
  });

  it("the per-instance ceiling stops a flood spread over many addresses", async () => {
    const d = deps();
    for (let i = 0; i < RULES.verifyInstanceLocal.limit; i++) await verifyPublicCode("bad", `ip${i}`, d);
    expect(await verifyPublicCode(code(), "fresh-ip", d)).toEqual({ status: "rate_limited" });
  });

  it("the cache key is a hash: it never contains the code", () => {
    const c = generateVerificationCode();
    expect(verifyCacheKey(c)).not.toContain(c);
    expect(verifyCacheKey(c)).toBe(verifyCacheKey(c));
  });
});

describe("certificate facts for the public answer", () => {
  it("only an ISSUED certificate with a serial", () => {
    expect(toPublicCertificateFacts({ type: "TRANSFER", serialNo: "T/1", copyKind: "DUPLICATE", status: "ISSUED" })).toEqual({ type: "TRANSFER", serialNo: "T/1", duplicate: true });
    expect(toPublicCertificateFacts({ type: "TRANSFER", serialNo: "T/1", copyKind: "ORIGINAL", status: "CANCELLED" })).toBeNull();
    expect(toPublicCertificateFacts({ type: "TRANSFER", serialNo: null, copyKind: "ORIGINAL", status: "ISSUING" })).toBeNull();
    expect(toPublicCertificateFacts(null)).toBeNull();
  });
});

describe("TtlCache", () => {
  it("drops the least recently used entry at the cap and expires entries", () => {
    const c = new TtlCache<number>(1000, 2);
    c.set("a", 1, 0);
    c.set("b", 2, 0);
    c.get("a", 1); // a is now most recent
    c.set("c", 3, 2);
    expect(c.get("b", 3)).toBeUndefined();
    expect(c.get("a", 3)).toBe(1);
    expect(c.get("a", 2000)).toBeUndefined();
    expect(c.size).toBe(1);
  });
});

describe("printed verify address and input", () => {
  it("host + path only, never a code; undefined for a missing or non-web URL", () => {
    expect(verifyAddress("https://school.example.org")).toBe("school.example.org/verify");
    expect(verifyAddress("https://school.example.org/erp-base/")).toBe("school.example.org/erp-base/verify");
    expect(verifyAddress("http://localhost:3000")).toBe("localhost:3000/verify");
    expect(verifyAddress(undefined)).toBeUndefined();
    expect(verifyAddress("not a url")).toBeUndefined();
    expect(verifyAddress("ftp://x.org")).toBeUndefined();
  });
  it("the form schema is strict and length-capped", () => {
    expect(verifyCodeSchema.safeParse({ code: "  7K3M-Q9TX-2B4R-HJ6N " }).success).toBe(true);
    expect(verifyCodeSchema.safeParse({ code: "" }).success).toBe(false);
    expect(verifyCodeSchema.safeParse({ code: "x".repeat(65) }).success).toBe(false);
    expect(verifyCodeSchema.safeParse({ code: "7K3M", extra: 1 }).success).toBe(false);
  });
});

describe("wiring (source)", () => {
  const read = (p: string) => readFileSync(new URL(`../../${p}`, import.meta.url), "utf8");
  it("the page posts the code (no query string) and strips a fragment from history", () => {
    const form = read("src/app/(public)/verify/verify-form.tsx");
    expect(form).toMatch(/history\.replaceState\(/);
    expect(form).not.toMatch(/searchParams|useSearchParams|\?code=/);
    expect(read("src/app/(public)/verify/actions.ts")).toMatch(/verifyPublicCode\(/);
    expect(read("src/app/(public)/verify/page.tsx")).not.toMatch(/force-static|revalidate\s*=/);
  });
  it("the public action never calls the unthrottled verifyDocument", () => {
    expect(read("src/app/(public)/verify/actions.ts")).not.toMatch(/verifyDocument/);
  });
});
