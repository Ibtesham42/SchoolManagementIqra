import { describe, expect, it } from "vitest";
import { readTable, TABLE_LIMITS, toXlsx } from "@/lib/import/tabular";

/** "Up to 500 rows per file" = 500 records: the header row comes on top (7F closure, found by the 500-row import test). */
describe("row limit counts data rows", () => {
  const csv = (n: number) => new TextEncoder().encode(["Name", ...Array.from({ length: n }, (_, i) => `r${i}`)].join("\n"));
  it("CSV: header + maxRows is accepted; header + maxRows + 1 is refused", async () => {
    expect((await readTable(csv(TABLE_LIMITS.maxRows), "a.csv")).rows).toHaveLength(TABLE_LIMITS.maxRows + 1);
    await expect(readTable(csv(TABLE_LIMITS.maxRows + 1), "a.csv")).rejects.toThrow(/more than 500 rows/);
  });
  it("XLSX: the same boundary", async () => {
    const rows = (n: number) => Array.from({ length: n }, (_, i) => [`r${i}`]);
    expect((await readTable(await toXlsx("S", ["Name"], rows(TABLE_LIMITS.maxRows)), "a.xlsx")).rows).toHaveLength(TABLE_LIMITS.maxRows + 1);
    await expect(readTable(await toXlsx("S", ["Name"], rows(TABLE_LIMITS.maxRows + 1)), "a.xlsx")).rejects.toThrow(/too large|more than/);
  });
});
