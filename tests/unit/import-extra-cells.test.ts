import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ValidationError } from "@/lib/errors";
import { assertNoExtraCells, parseCsvTable, parseXlsxTable, readTable, toXlsx } from "@/lib/import/tabular";

/**
 * KI-112 (owner decision 2026-12-05): a data row with more columns than the header row is refused, row by row, and
 * the whole import is blocked — for every import (they all read through lib/import/tabular). The case that found it:
 * an unquoted "Rs. 1,250.50" in a hand-made CSV became the cells "Rs. 1" and "250.50" and imported Rs. 1.00.
 */
const header = "Student ID,Name,Class,Section,Previous dues (Rs.)";

describe("KI-112: rows wider than the header are refused", () => {
  it("an unquoted amount with a thousands separator is refused, naming the row, column and extra value", () => {
    const csv = `${header}\nSTU-1,Synthetic Payer,,,Rs. 1,250.50\n`;
    let err: unknown;
    try {
      parseCsvTable(csv);
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(ValidationError);
    const v = err as ValidationError;
    expect(v.message).toContain('row 2 (extra value "250.50" in column F)');
    expect(v.message).toContain("Nothing was imported");
    expect(v.message).toMatch(/double quotes/);
    expect(v.details).toEqual([{ path: "row.2", message: "Row 2 has more columns than the header row (column F)." }]);
  });

  it("the same amount quoted, as Excel saves it, is one cell and reads correctly", () => {
    expect(parseCsvTable(`${header}\nSTU-1,Synthetic Payer,,,"Rs. 1,250.50"\n`)).toEqual([
      ["Student ID", "Name", "Class", "Section", "Previous dues (Rs.)"],
      ["STU-1", "Synthetic Payer", "", "", "Rs. 1,250.50"],
    ]);
  });

  it("empty or blank trailing cells are not extra columns; a short row is fine", () => {
    expect(() => parseCsvTable(`${header},,\nSTU-1,A,,,10,, \nSTU-2,B\n`)).not.toThrow();
  });

  it("every offending row is listed (five in the message, a count for all), so the person can fix them in one go", () => {
    const rows = Array.from({ length: 7 }, (_, i) => `STU-${i + 1},X,,,Rs. 1,000`);
    expect(() => parseCsvTable(`${header}\n${rows.join("\n")}\n`)).toThrow(/^7 rows have more columns than the header row: row 2 .*row 6 \(extra value "000" in column F\); …\./);
  });

  it("XLSX: the error names the sheet's own row number", async () => {
    const xlsx = await toXlsx("Dues", ["Student ID", "Amount"], [["STU-1", "100"], [], ["STU-2", "1", "250.50"]]);
    await expect(parseXlsxTable(xlsx)).rejects.toThrow('row 4 (extra value "250.50" in column C)');
    await expect(readTable(xlsx, "dues.xlsx")).rejects.toBeInstanceOf(ValidationError);
  });

  it("the check itself: header width is its last non-empty cell", () => {
    expect(() => assertNoExtraCells([["a", "", "c", ""], ["1", "2", "3", ""]])).not.toThrow();
    expect(() => assertNoExtraCells([["a", "", "c", ""], ["1", "2", "3", "4"]])).toThrow(/column D/);
    expect(() => assertNoExtraCells([["a"]])).not.toThrow();
  });

  it("both imports read uploads only through readTable (so the rule applies to each)", () => {
    for (const f of ["src/modules/fees/opening-balances.service.ts", "src/modules/academic/marks-import.service.ts"]) {
      const src = readFileSync(f, "utf8");
      expect(src, f).toContain("await readTable(file.bytes, file.fileName)");
      expect(src, f).not.toMatch(/papaparse|exceljs/);
    }
  });
});
