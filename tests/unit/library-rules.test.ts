import { describe, expect, it } from "vitest";
import {
  addDays,
  borrowerProblem,
  canonicalIsbn,
  categoryProblem,
  daysBetween,
  daysLate,
  dueDate,
  issueProblem,
  nameKeyOf,
  overdueFine,
  renewal,
  replacementCharge,
  type LoanRule,
} from "@/modules/library/library-rules";
import { readLibrarySettings, librarySettingsSchema } from "@/modules/settings/settings.schemas";

const RULE: LoanRule = { maxOpen: 2, loanDays: 14, renewals: 1 };
const FINE = { perDay: "2.00", graceDays: 2, cap: "50.00" };

describe("dates (school-local YYYY-MM-DD, calendar days)", () => {
  it("adds days across month, year and leap-day boundaries", () => {
    expect(addDays("2027-01-25", 14)).toBe("2027-02-08");
    expect(addDays("2027-12-25", 14)).toBe("2028-01-08");
    expect(addDays("2028-02-28", 1)).toBe("2028-02-29");
    expect(addDays("2027-02-28", 1)).toBe("2027-03-01");
    expect(dueDate("2027-06-01", RULE)).toBe("2027-06-15");
  });
  it("refuses malformed dates", () => {
    expect(() => addDays("2027-6-1", 1)).toThrow(RangeError);
    expect(() => daysBetween("x", "2027-01-01")).toThrow(RangeError);
  });
  it("days late is 0 on or before the due date", () => {
    expect(daysLate("2027-06-15", "2027-06-14")).toBe(0);
    expect(daysLate("2027-06-15", "2027-06-15")).toBe(0);
    expect(daysLate("2027-06-15", "2027-06-16")).toBe(1);
    expect(daysLate("2027-06-15", "2027-07-15")).toBe(30);
  });
});

describe("overdue fine (O11): per day after grace, capped, decimal money", () => {
  it.each([
    [0, null],
    [2, null], // inside grace
    [3, "2.00"],
    [10, "16.00"],
    [27, "50.00"], // exactly the cap
    [200, "50.00"], // capped
  ])("%i days late → %s", (late, want) => {
    const f = overdueFine(late, FINE);
    expect(f === null ? null : f.toFixed(2)).toBe(want);
  });
  it("0 per day = no fines; no cap = uncapped; fractional rates stay exact", () => {
    expect(overdueFine(30, { perDay: "0.00", graceDays: 0, cap: null })).toBeNull();
    expect(overdueFine(1000, { perDay: "1.00", graceDays: 0, cap: null })!.toFixed(2)).toBe("1000.00");
    expect(overdueFine(3, { perDay: "0.10", graceDays: 0, cap: null })!.toFixed(2)).toBe("0.30"); // never 0.30000000000000004
  });
  it("replacement charge: entered amount, else the copy price, else none", () => {
    expect(replacementCharge("350", "499.00")!.toFixed(2)).toBe("350.00");
    expect(replacementCharge(null, "499.00")!.toFixed(2)).toBe("499.00");
    expect(replacementCharge(" ", null)).toBeNull();
    expect(replacementCharge("0", "10")).toBeNull();
  });
});

describe("who may borrow (L2)", () => {
  it("students: ACTIVE enrollment in the ACTIVE session only", () => {
    expect(borrowerProblem({ kind: "STUDENT", enrollmentStatus: "ACTIVE", sessionStatus: "ACTIVE", deleted: false })).toBeNull();
    for (const enrollmentStatus of ["PROMOTED", "DETAINED", "LEFT", null] as const) expect(borrowerProblem({ kind: "STUDENT", enrollmentStatus, sessionStatus: "ACTIVE", deleted: false })).not.toBeNull();
    for (const sessionStatus of ["PLANNED", "CLOSED", null] as const) expect(borrowerProblem({ kind: "STUDENT", enrollmentStatus: "ACTIVE", sessionStatus, deleted: false })).not.toBeNull();
    expect(borrowerProblem({ kind: "STUDENT", enrollmentStatus: "ACTIVE", sessionStatus: "ACTIVE", deleted: true })).not.toBeNull();
  });
  it("staff: ACTIVE only — on leave, resigned, terminated, retired refused", () => {
    expect(borrowerProblem({ kind: "EMPLOYEE", employmentStatus: "ACTIVE", deleted: false })).toBeNull();
    expect(borrowerProblem({ kind: "EMPLOYEE", employmentStatus: "ON_LEAVE", deleted: false })).toMatch(/on leave/);
    for (const employmentStatus of ["RESIGNED", "TERMINATED", "RETIRED"] as const) expect(borrowerProblem({ kind: "EMPLOYEE", employmentStatus, deleted: false })).not.toBeNull();
  });
});

describe("issue limits and blocks (O15, L2)", () => {
  it("refuses when blocked, when no rule is set, and past the limit", () => {
    expect(issueProblem({ rule: RULE, openLoans: 0, count: 1, blocked: true, overdueOpen: 0 })).toMatch(/blocked/);
    expect(issueProblem({ rule: null, openLoans: 0, count: 1, blocked: false, overdueOpen: 0 })).toMatch(/loan rules/);
    expect(issueProblem({ rule: RULE, openLoans: 1, count: 1, blocked: false, overdueOpen: 0 })).toBeNull();
    expect(issueProblem({ rule: RULE, openLoans: 1, count: 2, blocked: false, overdueOpen: 0 })).toMatch(/1 more/);
    expect(issueProblem({ rule: RULE, openLoans: 2, count: 1, blocked: false, overdueOpen: 0 })).toMatch(/most allowed/);
    expect(issueProblem({ rule: RULE, openLoans: 0, count: 0, blocked: false, overdueOpen: 0 })).not.toBeNull();
  });
});

describe("renewal (O15)", () => {
  const base = { rule: RULE, renewals: 0, dueOn: "2027-06-15", returnedOn: null, today: "2027-06-10", blocked: false };
  it("renews from today for the loan days, never earlier than the current due date", () => {
    expect(renewal(base)).toEqual({ ok: true, dueOn: "2027-06-24" });
    expect(renewal({ ...base, rule: { ...RULE, loanDays: 1 } })).toEqual({ ok: true, dueOn: "2027-06-15" });
  });
  it("refuses: returned, blocked, no rule, at the limit, renewals off, overdue", () => {
    expect(renewal({ ...base, returnedOn: "2027-06-12" }).ok).toBe(false);
    expect(renewal({ ...base, blocked: true })).toEqual({ ok: false, problem: expect.stringMatching(/blocked/) });
    expect(renewal({ ...base, rule: null }).ok).toBe(false);
    expect(renewal({ ...base, renewals: 1 })).toEqual({ ok: false, problem: expect.stringMatching(/most times/) });
    expect(renewal({ ...base, rule: { ...RULE, renewals: 0 } })).toEqual({ ok: false, problem: "Renewals are not allowed." });
    expect(renewal({ ...base, today: "2027-06-16" })).toEqual({ ok: false, problem: expect.stringMatching(/overdue/) });
    expect(renewal({ ...base, today: "2027-06-15" }).ok).toBe(true); // due today is not overdue
  });
});

describe("categories (L1) and catalogue keys", () => {
  it("an inactive category can't be given to a book, but a book may keep the one it has", () => {
    expect(categoryProblem({ id: "a", isActive: true }, null)).toBeNull();
    expect(categoryProblem({ id: "a", isActive: false }, null)).not.toBeNull();
    expect(categoryProblem({ id: "a", isActive: false }, "b")).not.toBeNull();
    expect(categoryProblem({ id: "a", isActive: false }, "a")).toBeNull();
  });
  it("name keys ignore case and spacing", () => {
    expect(nameKeyOf("  Reference   Books ")).toBe("reference books");
    expect(nameKeyOf("FICTION")).toBe(nameKeyOf("fiction"));
  });
  it("ISBN: check digit validated; hyphens and spaces dropped; X upper case", () => {
    expect(canonicalIsbn("978-0-306-40615-7")).toBe("9780306406157");
    expect(canonicalIsbn("978-0-306-40615-8")).toBeNull();
    expect(canonicalIsbn("0-306-40615-2")).toBe("0306406152");
    expect(canonicalIsbn("0 8044 2957 x")).toBe("080442957X");
    expect(canonicalIsbn("0306406153")).toBeNull();
    expect(canonicalIsbn("12345")).toBeNull();
  });
});

describe("library settings (features.library)", () => {
  it("defaults: no loan rules (issuing refused), no fines, staff never fined", () => {
    expect(readLibrarySettings(undefined)).toEqual({ loanRules: { STUDENT: null, EMPLOYEE: null }, fines: { perDay: "0.00", graceDays: 0, cap: null, staffFines: false } });
    expect(readLibrarySettings({ library: "garbage" })).toEqual(readLibrarySettings({}));
  });
  it("keeps a valid block; strict and bounded", () => {
    const block = { loanRules: { STUDENT: { maxOpen: 2, loanDays: 14, renewals: 1 }, EMPLOYEE: null }, fines: { perDay: "1.50", graceDays: 3, cap: "100", staffFines: false } };
    expect(readLibrarySettings({ library: block })).toEqual(block);
    expect(librarySettingsSchema.safeParse({ ...block, extra: 1 }).success).toBe(false);
    expect(librarySettingsSchema.safeParse({ ...block, loanRules: { STUDENT: { maxOpen: 0, loanDays: 14, renewals: 1 }, EMPLOYEE: null } }).success).toBe(false);
    expect(librarySettingsSchema.safeParse({ ...block, fines: { ...block.fines, perDay: "1.234" } }).success).toBe(false);
    expect(librarySettingsSchema.safeParse({ ...block, fines: { ...block.fines, perDay: 1.5 } }).success).toBe(false);
  });
});
