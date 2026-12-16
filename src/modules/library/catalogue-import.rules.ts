/**
 * Phase 7B-M2 — legacy catalogue import (O14), pure. One row = one physical copy. Rows describing the same book are
 * grouped (ISBN when given, else title + authors); a book already in the catalogue is matched the same way and gets the
 * copies. The accession number on the label is kept verbatim (canonical form); blank = the next number from the
 * sequence. Categories must already exist and be active (L1) — the import never creates or reactivates one.
 * The service re-runs this plan inside the confirm transaction against the database as it is then.
 */
import { canonicalAccession, canonicalIsbn, nameKeyOf } from "./library-rules";

export const IMPORT_HEADER = ["Title", "Authors", "Category", "ISBN", "Publisher", "Edition", "Year", "Language", "Call No", "Accession No", "Acquired On", "Source", "Price"] as const;
type Col = (typeof IMPORT_HEADER)[number];
const REQUIRED: readonly Col[] = ["Title", "Authors", "Category"];
const SOURCES: Record<string, "PURCHASE" | "DONATION" | "OTHER"> = { "": "PURCHASE", purchase: "PURCHASE", purchased: "PURCHASE", donation: "DONATION", donated: "DONATION", other: "OTHER" };
const MONEY = /^\d{1,10}(\.\d{1,2})?$/;

export interface ImportCategory {
  id: string;
  nameKey: string;
  isActive: boolean;
}
export interface ImportBook {
  id: string;
  isbn: string | null;
  titleKey: string;
  authorsKey: string;
}
export interface PlannedBook {
  key: string;
  existingId: string | null;
  title: string;
  authors: string;
  categoryId: string;
  isbn: string | null;
  publisher: string | null;
  edition: string | null;
  publishedYear: number | null;
  language: string | null;
  callNo: string | null;
}
export interface PlannedCopy {
  row: number;
  bookKey: string;
  accessionNo: string | null; // null = generate
  acquiredOn: string | null;
  source: "PURCHASE" | "DONATION" | "OTHER";
  price: string | null;
}
export interface ImportPlan {
  fileProblem: string | null;
  problems: { row: number; message: string }[];
  books: PlannedBook[];
  copies: PlannedCopy[];
  counts: { rows: number; newBooks: number; existingBooks: number; copies: number; generated: number };
}

const clean = (s: string | undefined) => (s ?? "").normalize("NFC").trim().replace(/\s+/g, " ");
const opt = (s: string, max: number): string | null | undefined => (s === "" ? null : s.length > max ? undefined : s);
export const authorsKeyOf = nameKeyOf;
const bookKeyOf = (isbn: string | null, titleKey: string, authorsKey: string) => (isbn ? `isbn:${isbn}` : `ta:${titleKey}|${authorsKey}`);

function isIsoDate(v: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(`${v}T00:00:00.000Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}

export function planCatalogueImport(
  table: readonly (readonly string[])[],
  input: { categories: readonly ImportCategory[]; books: readonly ImportBook[]; takenAccessions: ReadonlySet<string>; today: string },
): ImportPlan {
  const empty = (fileProblem: string): ImportPlan => ({ fileProblem, problems: [], books: [], copies: [], counts: { rows: 0, newBooks: 0, existingBooks: 0, copies: 0, generated: 0 } });
  if (table.length === 0) return empty("The file is empty.");
  const header = table[0]!.map((h) => clean(h).toLowerCase());
  const col: Partial<Record<Col, number>> = {};
  for (const name of IMPORT_HEADER) {
    const i = header.indexOf(name.toLowerCase());
    if (i >= 0) col[name] = i;
  }
  const missing = REQUIRED.filter((c) => col[c] === undefined);
  if (missing.length) return empty(`Missing column${missing.length > 1 ? "s" : ""}: ${missing.join(", ")}. Download the template for the expected columns.`);
  const unknown = header.filter((h) => h !== "" && !IMPORT_HEADER.some((c) => c.toLowerCase() === h));
  if (unknown.length) return empty(`Unknown column${unknown.length > 1 ? "s" : ""}: ${unknown.slice(0, 3).join(", ")}.`);

  const catByKey = new Map(input.categories.map((c) => [c.nameKey, c]));
  const byIsbn = new Map(input.books.filter((b) => b.isbn).map((b) => [b.isbn!, b]));
  const byTa = new Map(input.books.map((b) => [`${b.titleKey}|${b.authorsKey}`, b]));
  const books = new Map<string, PlannedBook>();
  const copies: PlannedCopy[] = [];
  const problems: { row: number; message: string }[] = [];
  const seenAcc = new Map<string, number>();
  let rows = 0;

  for (let r = 1; r < table.length; r++) {
    const cells = table[r]!;
    const get = (c: Col) => (col[c] === undefined ? "" : clean(cells[col[c]!]));
    if (IMPORT_HEADER.every((c) => get(c) === "")) continue; // blank line
    rows++;
    const rowNo = r + 1;
    const bad = (message: string) => problems.push({ row: rowNo, message });
    const title = get("Title");
    const authors = get("Authors");
    if (!title || title.length > 200) { bad(title ? "Title is longer than 200 characters." : "Enter the title."); continue; }
    if (!authors || authors.length > 300) { bad(authors ? "Authors are longer than 300 characters." : "Enter the author(s)."); continue; }
    const cat = catByKey.get(nameKeyOf(get("Category")));
    if (!get("Category")) { bad("Enter the category."); continue; }
    if (!cat) { bad(`No category named "${get("Category")}". Add it under Categories first.`); continue; }
    if (!cat.isActive) { bad(`The category "${get("Category")}" is no longer in use.`); continue; }
    const isbnRaw = get("ISBN");
    const isbn = isbnRaw === "" ? null : canonicalIsbn(isbnRaw);
    if (isbnRaw !== "" && !isbn) { bad("The ISBN is not valid (check the last digit)."); continue; }
    const yearRaw = get("Year");
    const year = yearRaw === "" ? null : /^\d{4}$/.test(yearRaw) && Number(yearRaw) >= 1450 && Number(yearRaw) <= 2100 ? Number(yearRaw) : undefined;
    if (year === undefined) { bad("Year must be four digits, like 2019."); continue; }
    const publisher = opt(get("Publisher"), 120);
    const edition = opt(get("Edition"), 40);
    const language = opt(get("Language"), 30);
    const callNo = opt(get("Call No"), 30);
    if (publisher === undefined || edition === undefined || language === undefined || callNo === undefined) { bad("Publisher, edition, language or call number is too long."); continue; }
    const accRaw = get("Accession No");
    const accessionNo = accRaw === "" ? null : canonicalAccession(accRaw);
    if (accRaw !== "" && !accessionNo) { bad("Accession number: letters, digits, / . - only; at most 20."); continue; }
    if (accessionNo) {
      if (input.takenAccessions.has(accessionNo)) { bad(`Accession number ${accessionNo} is already in the catalogue.`); continue; }
      const first = seenAcc.get(accessionNo);
      if (first !== undefined) { bad(`Accession number ${accessionNo} is also on row ${first}.`); continue; }
      seenAcc.set(accessionNo, rowNo);
    }
    const acquiredOn = get("Acquired On");
    if (acquiredOn !== "" && (!isIsoDate(acquiredOn) || acquiredOn > input.today)) { bad("Acquired On must be a date like 2019-06-30, not in the future."); continue; }
    const source = SOURCES[get("Source").toLowerCase()];
    if (!source) { bad("Source must be Purchase, Donation or Other."); continue; }
    const price = get("Price").replace(/^₹\s*/, "").replace(/,/g, "");
    if (price !== "" && !MONEY.test(price)) { bad("Price must be an amount like 250 or 249.50."); continue; }

    const titleKey = nameKeyOf(title);
    const authorsKey = authorsKeyOf(authors);
    const existing = (isbn ? byIsbn.get(isbn) : undefined) ?? (isbn ? undefined : byTa.get(`${titleKey}|${authorsKey}`));
    const key = existing ? `id:${existing.id}` : bookKeyOf(isbn, titleKey, authorsKey);
    const planned = books.get(key);
    if (planned) {
      if (!existing && planned.categoryId !== cat.id) { bad("The same book is listed with a different category on another row."); continue; }
    } else {
      books.set(key, { key, existingId: existing?.id ?? null, title, authors, categoryId: cat.id, isbn, publisher, edition, publishedYear: year, language, callNo });
    }
    copies.push({ row: rowNo, bookKey: key, accessionNo, acquiredOn: acquiredOn || null, source, price: price || null });
  }
  if (rows === 0) return empty("The file has no rows to import.");
  const list = [...books.values()];
  return {
    fileProblem: null,
    problems,
    books: list,
    copies,
    counts: { rows, newBooks: list.filter((b) => !b.existingId).length, existingBooks: list.filter((b) => b.existingId).length, copies: copies.length, generated: copies.filter((c) => !c.accessionNo).length },
  };
}
