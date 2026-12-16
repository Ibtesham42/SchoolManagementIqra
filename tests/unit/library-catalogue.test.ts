import { describe, expect, it } from "vitest";
import { IMPORT_HEADER, planCatalogueImport } from "@/modules/library/catalogue-import.rules";
import { accessionFormatProblem, accessionSeqOf, canonicalAccession, DEFAULT_ACCESSION_FORMAT } from "@/modules/library/library-rules";
import { addCopiesSchema, copyStatusSchema, createBookSchema, catalogueFilterSchema } from "@/modules/library/library.schemas";
import { canIssueLibrary, canManageLibrary, canReadLibrary } from "@/modules/library/library.policy";
import { formatSequence } from "@/lib/sequence";
import type { AuthContext } from "@/lib/rbac/authorize";

const H = [...IMPORT_HEADER];
const row = (o: Partial<Record<(typeof IMPORT_HEADER)[number], string>>) => H.map((h) => o[h] ?? "");
const CATS = [
  { id: "cat-fiction", nameKey: "fiction", isActive: true },
  { id: "cat-old", nameKey: "old stock", isActive: false },
];
const base = { categories: CATS, books: [], takenAccessions: new Set<string>(), today: "2027-01-15" };

describe("accession numbers (O14)", () => {
  it("default format is a plain running number; only {CODE} and {SEQ} are allowed", () => {
    expect(formatSequence(DEFAULT_ACCESSION_FORMAT, 7, {})).toBe("00007");
    expect(accessionFormatProblem("{SEQ:5}")).toBeNull();
    expect(accessionFormatProblem("{CODE}/{SEQ:4}")).toBeNull();
    expect(accessionFormatProblem("{YYYY}-{SEQ}")).toMatch(/only/);
    expect(accessionFormatProblem("ACC")).toMatch(/exactly one/);
  });
  it("legacy numbers are canonical (trim, upper case, no inner spaces)", () => {
    expect(canonicalAccession("  r / 12 ")).toBe("R/12");
    expect(canonicalAccession("00123")).toBe("00123");
    expect(canonicalAccession("")).toBeNull();
    expect(canonicalAccession("A".repeat(21))).toBeNull();
    expect(canonicalAccession("#12")).toBeNull();
  });
  it("finds the running number of a legacy number that follows the format, so the counter can skip past it", () => {
    expect(accessionSeqOf("00123", "{SEQ:5}", null)).toBe(123);
    expect(accessionSeqOf("123456", "{SEQ:5}", null)).toBe(123456); // wider than the padding still counts
    expect(accessionSeqOf("DPS/0042", "{CODE}/{SEQ:4}", "DPS")).toBe(42);
    expect(accessionSeqOf("XYZ/0042", "{CODE}/{SEQ:4}", "DPS")).toBeNull();
    expect(accessionSeqOf("R/12", "{SEQ:5}", null)).toBeNull();
    expect(accessionSeqOf("ACC.12", "ACC.{SEQ}", null)).toBe(12);
    expect(accessionSeqOf("ACCX12", "ACC.{SEQ}", null)).toBeNull(); // "." is literal, not a wildcard
    expect(accessionSeqOf("99999999999", "{SEQ}", null)).toBeNull(); // beyond the counter's range
  });
});

describe("catalogue import plan (legacy stock)", () => {
  it("refuses a file without the required columns or with unknown columns", () => {
    expect(planCatalogueImport([["Title", "Category"]], base).fileProblem).toMatch(/Authors/);
    expect(planCatalogueImport([[...H, "Shelf"]], base).fileProblem).toMatch(/Unknown column/);
    expect(planCatalogueImport([H], base).fileProblem).toMatch(/no rows/);
  });
  it("groups copies of one book (ISBN, else title + authors) and keeps legacy accession numbers", () => {
    const plan = planCatalogueImport(
      [
        H,
        row({ Title: "Sample Book", Authors: "A. Author", Category: "Fiction", ISBN: "978-0-306-40615-7", "Accession No": "00010" }),
        row({ Title: "Sample Book", Authors: "A. Author", Category: "fiction", ISBN: "9780306406157", "Accession No": " 00011 " }),
        row({ Title: "Another  Book", Authors: "B. Writer", Category: "FICTION" }),
        row({ Title: "another book", Authors: "b. writer", Category: "Fiction", Source: "Donation", Price: "₹1,250.50" }),
        row({}),
      ],
      base,
    );
    expect(plan.fileProblem).toBeNull();
    expect(plan.problems).toEqual([]);
    expect(plan.counts).toEqual({ rows: 4, newBooks: 2, existingBooks: 0, copies: 4, generated: 2 });
    expect(plan.copies.map((c) => c.accessionNo)).toEqual(["00010", "00011", null, null]);
    expect(plan.copies[3]).toMatchObject({ source: "DONATION", price: "1250.50" });
  });
  it("adds copies to a book already in the catalogue", () => {
    const plan = planCatalogueImport([H, row({ Title: "Sample Book", Authors: "A. Author", Category: "Fiction", ISBN: "9780306406157" })], {
      ...base,
      books: [{ id: "book-1", isbn: "9780306406157", titleKey: "sample book", authorsKey: "a. author" }],
    });
    expect(plan.counts).toMatchObject({ newBooks: 0, existingBooks: 1, copies: 1 });
    expect(plan.books[0]!.existingId).toBe("book-1");
  });
  it.each([
    [{ Title: "", Authors: "X", Category: "Fiction" }, /title/],
    [{ Title: "T", Authors: "X", Category: "Science" }, /No category named/],
    [{ Title: "T", Authors: "X", Category: "Old Stock" }, /no longer in use/],
    [{ Title: "T", Authors: "X", Category: "Fiction", ISBN: "9780306406158" }, /ISBN/],
    [{ Title: "T", Authors: "X", Category: "Fiction", Year: "19" }, /Year/],
    [{ Title: "T", Authors: "X", Category: "Fiction", "Accession No": "#1" }, /Accession/],
    [{ Title: "T", Authors: "X", Category: "Fiction", "Acquired On": "2027-02-01" }, /future/],
    [{ Title: "T", Authors: "X", Category: "Fiction", "Acquired On": "2019-02-30" }, /date/],
    [{ Title: "T", Authors: "X", Category: "Fiction", Source: "Gift" }, /Source/],
    [{ Title: "T", Authors: "X", Category: "Fiction", Price: "12.345" }, /Price/],
  ])("row problem: %o", (cells, message) => {
    const plan = planCatalogueImport([H, row(cells)], base);
    expect(plan.problems).toHaveLength(1);
    expect(plan.problems[0]).toMatchObject({ row: 2, message: expect.stringMatching(message) });
  });
  it("accession numbers: refused when already used, or listed twice in the file", () => {
    const taken = planCatalogueImport([H, row({ Title: "T", Authors: "X", Category: "Fiction", "Accession No": "00001" })], { ...base, takenAccessions: new Set(["00001"]) });
    expect(taken.problems[0]!.message).toMatch(/already in the catalogue/);
    const twice = planCatalogueImport(
      [H, row({ Title: "T", Authors: "X", Category: "Fiction", "Accession No": "a1" }), row({ Title: "U", Authors: "Y", Category: "Fiction", "Accession No": "A1" })],
      base,
    );
    expect(twice.problems).toEqual([{ row: 3, message: "Accession number A1 is also on row 2." }]);
  });
});

describe("catalogue form schemas", () => {
  it("book: ISBN validated and canonical; year optional; strict", () => {
    const ok = createBookSchema.parse({ title: " The  Book ", authors: "A", publisher: "", edition: "", publishedYear: "", isbn: "0-306-40615-2", language: "", callNo: "", categoryId: "cat1" });
    expect(ok).toMatchObject({ title: "The Book", isbn: "0306406152", publishedYear: null, publisher: null });
    expect(createBookSchema.safeParse({ ...ok, isbn: "0306406153", publishedYear: "" }).success).toBe(false);
    expect(createBookSchema.safeParse({ ...ok, isbn: "", publishedYear: "", extra: "x" }).success).toBe(false);
  });
  it("add copies: AUTO needs a count (1–50); MANUAL needs usable, distinct numbers", () => {
    const common = { bookId: "book1", acquiredOn: "", source: "PURCHASE", price: "" };
    expect(addCopiesSchema.parse({ ...common, accession: "AUTO", count: "3" })).toMatchObject({ count: 3, numbers: [] });
    expect(addCopiesSchema.safeParse({ ...common, accession: "AUTO", count: "" }).success).toBe(false);
    expect(addCopiesSchema.safeParse({ ...common, accession: "AUTO", count: "51" }).success).toBe(false);
    expect(addCopiesSchema.parse({ ...common, accession: "MANUAL", accessionNos: "r/1\n R/2 , 00003" }).numbers).toEqual(["R/1", "R/2", "00003"]);
    expect(addCopiesSchema.safeParse({ ...common, accession: "MANUAL", accessionNos: "R/1, r/1" }).success).toBe(false);
    expect(addCopiesSchema.safeParse({ ...common, accession: "MANUAL", accessionNos: "" }).success).toBe(false);
    expect(addCopiesSchema.safeParse({ ...common, accession: "MANUAL", accessionNos: "#1" }).success).toBe(false);
  });
  it("copy status: only AVAILABLE / WITHDRAWN here; withdrawing needs a reason", () => {
    expect(copyStatusSchema.safeParse({ id: "c1", version: "1", status: "WITHDRAWN", reason: "" }).success).toBe(false);
    expect(copyStatusSchema.safeParse({ id: "c1", version: "1", status: "WITHDRAWN", reason: "Torn" }).success).toBe(true);
    expect(copyStatusSchema.safeParse({ id: "c1", version: "1", status: "ISSUED", reason: "" }).success).toBe(false);
  });
  it("catalogue filter: bounded page", () => {
    expect(catalogueFilterSchema.parse({ page: "x" }).page).toBe(1);
    expect(catalogueFilterSchema.safeParse({ page: "99999" }).success).toBe(false);
  });
});

describe("library policy: existing permissions at ALL only; never portal", () => {
  const ctx = (perms: [string, string][], portal = false) =>
    ({ userId: "u", username: "u", portal, permissions: new Map(perms.map(([k, s]) => [k, new Set([s])])), roleKeys: [], isSuperAdmin: false }) as unknown as AuthContext;
  it.each([
    [[["library.read", "ALL"]], true, false, false],
    [[["library.manage", "ALL"]], true, true, false],
    [[["library.issue", "ALL"]], true, false, true],
    [[["library.read", "SELF"]], false, false, false], // the Student role's grant (7G portal)
  ] as [[string, string][], boolean, boolean, boolean][])("%o", (perms, read, manage, issue) => {
    expect([canReadLibrary(ctx(perms)), canManageLibrary(ctx(perms)), canIssueLibrary(ctx(perms))]).toEqual([read, manage, issue]);
  });
  it("portal accounts never pass", () => {
    expect(canReadLibrary(ctx([["library.read", "ALL"]], true))).toBe(false);
  });
});
