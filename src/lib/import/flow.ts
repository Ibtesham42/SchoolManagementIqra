import { createHash } from "node:crypto";

/**
 * Phase 7F-M1 — the shared, pure part of every in-memory import (PHASE_7_PLAN §2.6, ADR-056): header matching against a
 * fixed column list, blank-row skipping with spreadsheet row numbers, in-file duplicate detection, a capped problem
 * list, date / phone checks, and a digest of the parsed table (the confirm step re-reads the same file and may compare
 * it). Imports nothing above `lib`. The module plans the rows and writes them in ONE transaction through its service.
 */
export const IMPORT_MAX_PROBLEMS = 200;

export type ImportTable = readonly (readonly string[])[];

/** Cell text: Unicode NFC, trimmed, inner whitespace collapsed. */
export const cleanCell = (s: string | undefined): string => (s ?? "").normalize("NFC").trim().replace(/\s+/g, " ");

export interface HeaderMatch<C extends string> {
  /** Column name → index in the file. Only columns present. */
  col: Partial<Record<C, number>>;
  /** A file-level problem (missing or unknown columns); null when the header is usable. */
  problem: string | null;
}

/** Case-insensitive match of the first row against `columns`; every `required` column must be present, nothing unknown. */
export function matchHeader<C extends string>(table: ImportTable, columns: readonly C[], required: readonly C[]): HeaderMatch<C> {
  if (table.length === 0) return { col: {}, problem: "The file is empty." };
  const header = table[0]!.map((h) => cleanCell(h).toLowerCase());
  const col: Partial<Record<C, number>> = {};
  for (const name of columns) {
    const i = header.indexOf(name.toLowerCase());
    if (i >= 0) {
      if (header.indexOf(name.toLowerCase(), i + 1) >= 0) return { col: {}, problem: `The column "${name}" appears twice.` };
      col[name] = i;
    }
  }
  const missing = required.filter((c) => col[c] === undefined);
  if (missing.length) return { col: {}, problem: `Missing column${missing.length > 1 ? "s" : ""}: ${missing.join(", ")}. Download the template for the expected columns.` };
  const unknown = header.filter((h) => h !== "" && !columns.some((c) => c.toLowerCase() === h));
  if (unknown.length) return { col: {}, problem: `Unknown column${unknown.length > 1 ? "s" : ""}: ${unknown.slice(0, 3).join(", ")}.` };
  return { col, problem: null };
}

export interface ImportRow<C extends string> {
  /** Spreadsheet row number (the header is row 1). */
  rowNo: number;
  get: (c: C) => string;
}

/** The data rows (header skipped, fully blank rows skipped), each with its spreadsheet row number. */
export function dataRows<C extends string>(table: ImportTable, match: HeaderMatch<C>, columns: readonly C[]): ImportRow<C>[] {
  const out: ImportRow<C>[] = [];
  for (let r = 1; r < table.length; r++) {
    const cells = table[r]!;
    const get = (c: C) => (match.col[c] === undefined ? "" : cleanCell(cells[match.col[c]!]));
    if (columns.every((c) => get(c) === "")) continue;
    out.push({ rowNo: r + 1, get });
  }
  return out;
}

/** Collects row problems (capped) and counts rows that had one. */
export class ProblemList {
  readonly problems: { row: number; message: string }[] = [];
  private readonly rows = new Set<number>();
  add(row: number, message: string): void {
    this.rows.add(row);
    if (this.problems.length < IMPORT_MAX_PROBLEMS) this.problems.push({ row, message });
  }
  has(row: number): boolean {
    return this.rows.has(row);
  }
  get rowCount(): number {
    return this.rows.size;
  }
}

/** Remembers natural keys seen in the file: `seen(key, row)` returns the earlier row number, or null the first time. */
export class InFileKeys {
  private readonly first = new Map<string, number>();
  seen(key: string, row: number): number | null {
    const prev = this.first.get(key);
    if (prev !== undefined) return prev;
    this.first.set(key, row);
    return null;
  }
}

/** A real calendar date written YYYY-MM-DD. */
export function isIsoDate(v: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(`${v}T00:00:00.000Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}

/** SHA-256 of the parsed table (cells cleaned, blank rows dropped) — identical files give identical digests whatever the format. */
export function tableDigest(table: ImportTable): string {
  const h = createHash("sha256");
  for (const row of table) {
    const cells = row.map((c) => cleanCell(c));
    if (cells.every((c) => c === "")) continue;
    h.update(JSON.stringify(cells));
    h.update("\n");
  }
  return h.digest("hex");
}
