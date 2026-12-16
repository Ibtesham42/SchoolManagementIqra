import { describe, expect, it } from "vitest";
import { ForbiddenError } from "@/lib/errors";
import { buildPermissionMap, hasPermission, scopeFor, type AuthContext } from "@/lib/rbac/authorize";
import { normalizeGrant, ROLES } from "@/lib/rbac/catalog";
import { blockBorrower, getBorrower, issueCopies, listOverdue, liftBlock, renewLoan, returnCopy, searchBorrowers } from "@/modules/library/desk.service";
import { listFines, postFine, settleFine, waiveFine } from "@/modules/library/fines.service";
import { exportLibraryReport, localDayStartUtc, viewLibraryReport } from "@/modules/library/library-reports.service";
import { canReadLibrary, canUseDesk } from "@/modules/library/library.policy";
import { fineFilterSchema, issueSchema, libraryReportQuerySchema, returnSchema } from "@/modules/library/library.schemas";
import { librarySettingsFormSchema } from "@/modules/settings/settings.schemas";
import { canEditLibrarySettings } from "@/modules/settings/settings.service";

/** Phase 7B-M3 / M4 / M5 — desk inputs, rules form, and permission gates (refused before any database access). */
function roleCtx(roleKey: string, extra: Partial<AuthContext> = {}): AuthContext {
  const role = ROLES.find((r) => r.key === roleKey)!;
  const rows = role.grants.map(normalizeGrant).map((g) => ({ roleKey, isSystem: !!role.isSystem, permissionKey: g.key, scope: g.scope }));
  return { userId: "u", username: "u", displayName: "U", roleKeys: [roleKey], sessionId: "s", isSuperAdmin: roleKey === "SUPER_ADMIN", permissions: buildPermissionMap(rows), ...extra };
}
const holdsAll = (c: AuthContext, k: "library.issue" | "library.manage" | "library.read") => hasPermission(c, k) && scopeFor(c, k) === "ALL";

describe("issue input", () => {
  it("splits accession numbers on lines, spaces and commas, canonicalises and de-duplicates", () => {
    const r = issueSchema.parse({ kind: "STUDENT", borrowerId: "stu_1234567890", accessionNos: " 00012\n00013, 00012 r/7 " });
    expect(r.accessionNos).toEqual(["00012", "00013", "R/7"]);
  });
  it("refuses none, more than 10, and unusable numbers", () => {
    expect(issueSchema.safeParse({ kind: "STUDENT", borrowerId: "stu_1234567890", accessionNos: "  " }).success).toBe(false);
    expect(issueSchema.safeParse({ kind: "STUDENT", borrowerId: "stu_1234567890", accessionNos: Array.from({ length: 11 }, (_, i) => String(i + 1)).join(" ") }).success).toBe(false);
    expect(issueSchema.safeParse({ kind: "STUDENT", borrowerId: "stu_1234567890", accessionNos: "ok1 <script>" }).success).toBe(false);
    expect(issueSchema.safeParse({ kind: "GUARDIAN", borrowerId: "x", accessionNos: "1" }).success).toBe(false);
    expect(issueSchema.safeParse({ kind: "STUDENT", borrowerId: "stu_1234567890", accessionNos: "1", extra: 1 }).success).toBe(false);
  });
});

describe("return input", () => {
  it("a charge only for lost / damaged; empty charge = the copy's price", () => {
    expect(returnSchema.parse({ accessionNo: " 00012 ", condition: "OK", charge: "" })).toEqual({ accessionNo: "00012", condition: "OK", charge: null });
    expect(returnSchema.safeParse({ accessionNo: "00012", condition: "OK", charge: "10" }).success).toBe(false);
    expect(returnSchema.parse({ accessionNo: "00012", condition: "LOST", charge: "249.50" }).charge).toBe("249.50");
    expect(returnSchema.safeParse({ accessionNo: "00012", condition: "LOST", charge: "-5" }).success).toBe(false);
    expect(returnSchema.safeParse({ accessionNo: "00012", condition: "LOST", charge: "1.234" }).success).toBe(false);
  });
});

describe("library rules form (O11, O15)", () => {
  const base = { studentMaxOpen: "", studentLoanDays: "", studentRenewals: "", staffMaxOpen: "", staffLoanDays: "", staffRenewals: "", finePerDay: "", graceDays: "", fineCap: "", staffFines: "" };
  it("all empty = no rules, no fines (the defaults)", () => {
    expect(librarySettingsFormSchema.parse(base)).toEqual({ loanRules: { STUDENT: null, EMPLOYEE: null }, fines: { perDay: "0.00", graceDays: 0, cap: null, staffFines: false } });
  });
  it("a rule is all three numbers or none", () => {
    const ok = librarySettingsFormSchema.parse({ ...base, studentMaxOpen: "2", studentLoanDays: "14", studentRenewals: "0", finePerDay: "1.50", graceDays: "2", fineCap: "50", staffFines: "on" });
    expect(ok.loanRules.STUDENT).toEqual({ maxOpen: 2, loanDays: 14, renewals: 0 });
    expect(ok.fines).toEqual({ perDay: "1.50", graceDays: 2, cap: "50", staffFines: true });
    const half = librarySettingsFormSchema.safeParse({ ...base, staffMaxOpen: "3" });
    expect(half.success).toBe(false);
    expect(half.error?.issues[0]?.path).toEqual(["staffMaxOpen"]);
  });
  it("refuses out-of-range numbers, bad money and unknown fields", () => {
    expect(librarySettingsFormSchema.safeParse({ ...base, studentMaxOpen: "0", studentLoanDays: "14", studentRenewals: "1" }).success).toBe(false);
    expect(librarySettingsFormSchema.safeParse({ ...base, studentMaxOpen: "2", studentLoanDays: "400", studentRenewals: "1" }).success).toBe(false);
    expect(librarySettingsFormSchema.safeParse({ ...base, finePerDay: "abc" }).success).toBe(false);
    expect(librarySettingsFormSchema.safeParse({ ...base, graceDays: "61" }).success).toBe(false);
    expect(librarySettingsFormSchema.safeParse({ ...base, other: "1" }).success).toBe(false);
  });
});

describe("report days in the school time zone (review L-1)", () => {
  it("a school-local date starts at local midnight", () => {
    expect(localDayStartUtc("2027-01-15", "Asia/Kolkata").toISOString()).toBe("2027-01-14T18:30:00.000Z");
    expect(localDayStartUtc("2027-01-15", "UTC").toISOString()).toBe("2027-01-15T00:00:00.000Z");
    expect(localDayStartUtc("2027-07-01", "America/New_York").toISOString()).toBe("2027-07-01T04:00:00.000Z");
  });
});

describe("filters", () => {
  it("fines register defaults to 'needs attention'", () => {
    expect(fineFilterSchema.parse({})).toEqual({ status: "ATTENTION", page: 1 });
    expect(fineFilterSchema.safeParse({ status: "PAID" }).success).toBe(false);
  });
  it("report dates are optional, ordered", () => {
    expect(libraryReportQuerySchema.parse({ report: "issues", from: "", to: "" })).toEqual({ report: "issues", from: null, to: null });
    expect(libraryReportQuerySchema.safeParse({ report: "issues", from: "2027-02-01", to: "2027-01-01" }).success).toBe(false);
    expect(libraryReportQuerySchema.safeParse({ report: "everything" }).success).toBe(false);
  });
});

describe("who can do what (refused before the database)", () => {
  it("desk = library.issue or library.manage at ALL, never library.read alone, never a portal account", () => {
    for (const role of ROLES) {
      const c = roleCtx(role.key);
      expect(canUseDesk(c), role.key).toBe(holdsAll(c, "library.issue") || holdsAll(c, "library.manage"));
      expect(canUseDesk(roleCtx(role.key, { portal: { kind: "STUDENT", studentId: "s" } } as Partial<AuthContext>)), `${role.key} portal`).toBe(false);
    }
    expect(canUseDesk(roleCtx("LIBRARIAN"))).toBe(true);
    expect(canUseDesk(roleCtx("STUDENT"))).toBe(false); // library.read SELF is the 7G portal grant
    expect(canReadLibrary(roleCtx("STUDENT"))).toBe(false);
  });
  it("rules are edited by library.manage (ALL) or settings.manage", () => {
    expect(canEditLibrarySettings(roleCtx("LIBRARIAN"))).toBe(true);
    expect(canEditLibrarySettings(roleCtx("TEACHER"))).toBe(false);
  });
  it("every desk, fines and named-report call refuses roles without the desk permission", async () => {
    const noDesk = ROLES.map((r) => roleCtx(r.key)).filter((c) => !canUseDesk(c));
    expect(noDesk.length).toBeGreaterThan(0);
    const ref = { kind: "STUDENT" as const, borrowerId: "stu_1234567890" };
    for (const c of noDesk) {
      await expect(searchBorrowers(c, "ab")).rejects.toBeInstanceOf(ForbiddenError);
      await expect(getBorrower(c, ref)).rejects.toBeInstanceOf(ForbiddenError);
      await expect(listOverdue(c, 1)).rejects.toBeInstanceOf(ForbiddenError);
      await expect(issueCopies(c, { ...ref, accessionNos: ["1"] })).rejects.toBeInstanceOf(ForbiddenError);
      await expect(returnCopy(c, { accessionNo: "1", condition: "OK", charge: null })).rejects.toBeInstanceOf(ForbiddenError);
      await expect(renewLoan(c, { loanId: "l", version: 1 })).rejects.toBeInstanceOf(ForbiddenError);
      await expect(listFines(c, { status: "ATTENTION", page: 1 })).rejects.toBeInstanceOf(ForbiddenError);
      await expect(postFine(c, { fineId: "f", version: 1 })).rejects.toBeInstanceOf(ForbiddenError);
      await expect(settleFine(c, { fineId: "f", version: 1, note: "n" })).rejects.toBeInstanceOf(ForbiddenError);
      await expect(viewLibraryReport(c, { report: "overdue", from: null, to: null })).rejects.toBeInstanceOf(ForbiddenError);
    }
  });
  it("blocks and waivers need library.manage", async () => {
    for (const c of ROLES.map((r) => roleCtx(r.key)).filter((x) => !holdsAll(x, "library.manage"))) {
      await expect(blockBorrower(c, { kind: "STUDENT", borrowerId: "stu_1234567890", reason: "r" })).rejects.toBeInstanceOf(ForbiddenError);
      await expect(liftBlock(c, { blockId: "b", version: 1, reason: "r" })).rejects.toBeInstanceOf(ForbiddenError);
      await expect(waiveFine(c, { fineId: "f", version: 1, reason: "r" })).rejects.toBeInstanceOf(ForbiddenError);
    }
  });
  it("CSV needs export.run on top of the report permission", async () => {
    for (const c of ROLES.map((r) => roleCtx(r.key)).filter((x) => !hasPermission(x, "export.run"))) {
      await expect(exportLibraryReport(c, { report: "accession", from: null, to: null })).rejects.toBeInstanceOf(ForbiddenError);
    }
  });
});
