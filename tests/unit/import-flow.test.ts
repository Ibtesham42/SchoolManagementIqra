import { describe, expect, it } from "vitest";
import { cleanCell, dataRows, IMPORT_MAX_PROBLEMS, InFileKeys, isIsoDate, matchHeader, ProblemList, tableDigest } from "@/lib/import/flow";
import { newRowId } from "@/lib/ids";
import { formatSequence, LEGACY_SEQ_MAX, legacyKeys, legacySequenceOf, sequenceKey } from "@/lib/sequence";

/** Phase 7F-M1 — the shared, pure import helpers and the legacy-number parser (O32). */
const COLS = ["Name", "Code", "Note"] as const;

describe("lib/import/flow", () => {
  it("matches the header case-insensitively and refuses missing, unknown or repeated columns", () => {
    expect(matchHeader([["  name ", "CODE"]], COLS, ["Name", "Code"]).problem).toBeNull();
    expect(matchHeader([["Name"]], COLS, ["Name", "Code"]).problem).toMatch(/Missing column: Code/);
    expect(matchHeader([["Name", "Code", "Colour"]], COLS, ["Name"]).problem).toMatch(/Unknown column: colour/);
    expect(matchHeader([["Name", "name"]], COLS, ["Name"]).problem).toMatch(/appears twice/);
    expect(matchHeader([], COLS, ["Name"]).problem).toMatch(/empty/);
  });

  it("returns data rows with spreadsheet row numbers, skipping blank rows; cells are cleaned", () => {
    const table = [["Name", "Code"], ["  Asha   Rao ", "A1"], ["", " "], ["Ravi", "B2"]];
    const m = matchHeader(table, COLS, ["Name"]);
    const rows = dataRows(table, m, COLS);
    expect(rows.map((r) => [r.rowNo, r.get("Name"), r.get("Note")])).toEqual([[2, "Asha Rao", ""], [4, "Ravi", ""]]);
    expect(cleanCell("e\u0301")).toBe("é");
  });

  it("caps the problem list but still counts every bad row", () => {
    const p = new ProblemList();
    for (let i = 0; i < IMPORT_MAX_PROBLEMS + 10; i++) p.add(i + 2, "bad");
    expect(p.problems).toHaveLength(IMPORT_MAX_PROBLEMS);
    expect(p.rowCount).toBe(IMPORT_MAX_PROBLEMS + 10);
    expect(p.has(IMPORT_MAX_PROBLEMS + 11)).toBe(true);
  });

  it("finds in-file duplicates and real calendar dates", () => {
    const k = new InFileKeys();
    expect(k.seen("x", 2)).toBeNull();
    expect(k.seen("x", 5)).toBe(2);
    expect(isIsoDate("2024-02-29")).toBe(true);
    expect(isIsoDate("2023-02-29")).toBe(false);
    expect(isIsoDate("29-02-2024")).toBe(false);
  });

  it("digests the parsed table: equal for the same data, different for any changed cell", () => {
    const a = [["Name", "Code"], ["Asha", "A1"]];
    expect(tableDigest(a)).toBe(tableDigest([["Name ", " Code"], ["Asha", "A1"], ["", ""]]));
    expect(tableDigest(a)).not.toBe(tableDigest([["Name", "Code"], ["Asha", "A2"]]));
    expect(tableDigest(a)).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe("newRowId", () => {
  it("has the cuid2 shape and does not repeat", () => {
    const ids = new Set(Array.from({ length: 5000 }, newRowId));
    expect(ids.size).toBe(5000);
    for (const id of [...ids].slice(0, 50)) expect(id).toMatch(/^[a-z][0-9a-z]{23}$/);
  });
});

describe("legacySequenceOf (O32)", () => {
  it("reads numbers the default formats could produce, for any year, and gives the counter key", () => {
    expect(legacySequenceOf("ADM-2019-0042", "ADM-{YYYY}-{SEQ:4}", "DPS")).toEqual({ seq: 42, tokens: { year: 2019 } });
    expect(legacySequenceOf("adm-2019-12345", "ADM-{YYYY}-{SEQ:4}", "DPS")?.seq).toBe(12345);
    expect(legacySequenceOf("DPS-2020-0007", "{CODE}-{YYYY}-{SEQ:4}", "DPS")).toEqual({ seq: 7, tokens: { year: 2020 } });
    expect(legacySequenceOf("XYZ-2020-0007", "{CODE}-{YYYY}-{SEQ:4}", "DPS")).toBeNull();
    expect(legacySequenceOf("ADM/2019/42", "ADM-{YYYY}-{SEQ:4}", "DPS")).toBeNull();
    expect(legacySequenceOf("ADM-2019-0000", "ADM-{YYYY}-{SEQ:4}", "DPS")).toBeNull();
    expect(legacySequenceOf("A19-5", "A{YY}-{SEQ}", null)).toEqual({ seq: 5, tokens: { year: 2019 } });
    expect(legacySequenceOf("R-15", "R-{SEQ}", null)).toEqual({ seq: 15, tokens: {} });
  });

  it("round-trips with formatSequence and sequenceKey for session / class formats", () => {
    const format = "{SESSION}/{CLASS}/{SEQ:3}";
    const tokens = { session: "2024-25", className: "C05" };
    const value = formatSequence(format, 9, tokens);
    const got = legacySequenceOf(value, format, null)!;
    expect(got.seq).toBe(9);
    expect(sequenceKey("admission_no", format, got.tokens)).toBe(sequenceKey("admission_no", format, tokens));
    for (const seq of [1, 99, 1000, 123456]) {
      const v = formatSequence("ADM-{YYYY}-{SEQ:4}", seq, { year: 2026 });
      const r = legacySequenceOf(v, "ADM-{YYYY}-{SEQ:4}", null)!;
      expect(r.seq).toBe(seq);
      expect(sequenceKey("admission_no", "ADM-{YYYY}-{SEQ:4}", r.tokens)).toBe("admission_no:2026");
    }
  });

  it("with known class codes / session names, {CLASS}{SEQ} splits correctly (review 7F-M1 L1)", () => {
    expect(legacySequenceOf("C0512345", "{CLASS}{SEQ}", null)?.tokens.className).toBe("C"); // ambiguous without the list
    expect(legacySequenceOf("C0512345", "{CLASS}{SEQ}", null, { classes: ["C04", "C05", "C05-SCI"] })).toEqual({ seq: 12345, tokens: { className: "C05" } });
    expect(legacySequenceOf("c05-sci7", "{CLASS}{SEQ}", null, { classes: ["C05", "C05-SCI"] })).toEqual({ seq: 7, tokens: { className: "C05-SCI" } });
    expect(legacySequenceOf("X0512345", "{CLASS}{SEQ}", null, { classes: ["C05"] })).toBeNull();
    expect(legacySequenceOf("Ay2026/3", "{SESSION}/{SEQ}", null, { sessions: ["AY2026"] })).toEqual({ seq: 3, tokens: { session: "AY2026" } });
  });

  it("{YY} raises both centuries; {YYYY} and plain formats one key; the cap stays far below int4 (review 7F-M2)", () => {
    const yy = legacySequenceOf("EMP99042", "EMP{YY}{SEQ:3}", null)!;
    expect(legacyKeys("employee_code", "EMP{YY}{SEQ:3}", yy).sort()).toEqual(["employee_code:1999", "employee_code:2099"]);
    expect(legacyKeys("admission_no", "ADM-{YYYY}-{SEQ:4}", legacySequenceOf("ADM-2019-0042", "ADM-{YYYY}-{SEQ:4}", null)!)).toEqual(["admission_no:2019"]);
    expect(legacyKeys("x", "R-{SEQ}", legacySequenceOf("R-5", "R-{SEQ}", null)!)).toEqual(["x:all"]);
    expect(LEGACY_SEQ_MAX).toBeLessThan(2_147_483_647 / 1000);
  });

  it("refuses an invalid format", () => {
    expect(legacySequenceOf("A-1", "A-{NUM}", null)).toBeNull();
  });
});
