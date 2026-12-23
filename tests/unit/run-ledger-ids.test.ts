import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { newRowId } from "@/lib/ids";
import { isLedgerId, RunLedger, validateLedgerFile } from "../integration/run-ledger";

/** KI-130: the ledger accepts standard UUIDs (fee invoices) next to the id shapes it already took, and nothing else. */
const UUID = "3f2b8c1e-9a4d-4e6f-8b7a-0c1d2e3f4a5b";
const ACCEPTED: [string, string][] = [
  ["cuid2 (24 characters)", "tz4a98xxat96iws9zmbrgj3a"],
  ["UUID without hyphens (document ids)", UUID.replace(/-/g, "")],
  ["fixture id, 8 characters", "abc12345"],
  ["40 characters", "a".repeat(40)],
  ["UUID v4", UUID],
  ["UUID v7", "018f3c2a-7b1d-7c3e-9f00-1a2b3c4d5e6f"],
];
const REFUSED: [string, unknown][] = [
  ["7 characters", "abc1234"],
  ["41 characters", "a".repeat(41)],
  ["upper-case UUID", UUID.toUpperCase()],
  ["UUID with a character missing", UUID.slice(0, -1)],
  ["UUID with a character too many", `${UUID}0`],
  ["UUID with a non-hex letter", UUID.replace("3f2b", "3g2b")],
  ["UUID with a hyphen in the wrong place", "3f2b8c1e9-a4d-4e6f-8b7a-0c1d2e3f4a5b"],
  ["UUID with one hyphen missing", UUID.replace("-", "")],
  ["UUID with version 0", "3f2b8c1e-9a4d-0e6f-8b7a-0c1d2e3f4a5b"],
  ["UUID with a wrong variant", "3f2b8c1e-9a4d-4e6f-cb7a-0c1d2e3f4a5b"],
  ["nil UUID", "00000000-0000-0000-0000-000000000000"],
  ["UUID in braces", `{${UUID}}`],
  ["UUID with a line break", `${UUID}\n`],
  ["UUID with SQL after it", `${UUID}'; --`],
  ["two UUIDs", `${UUID},${UUID}`],
  ["hyphenated words", "fees-invoices"],
  ["composite key", "tz4a98xxat96iws9zmbrgj3a\u0000tz4a98xxat96iws9zmbrgj3b"],
  ["wildcard", "%"],
  ["empty text", ""],
  ["number", 12345678],
  ["object", { id: UUID }],
];
const ledger = () => RunLedger.forReview("unabc12345", "unit", new Date(), {});
const file = (id: unknown) => ({ run: "unabc12345", suite: "unit", startedAt: new Date().toISOString(), status: "open", rows: { fee_invoice: [id] } });

describe("run ledger ids (KI-130)", () => {
  it.each(ACCEPTED)("accepts %s, unchanged, when recording and when reading a ledger file", (_name, id) => {
    const l = ledger();
    expect(l.record("fee_invoice", id)).toEqual([id]);
    expect(l.ids("fee_invoice")).toEqual([id]);
    expect(validateLedgerFile(file(id))).toHaveProperty("ledger");
  });

  it("accepts every id the app generates", () => {
    for (let i = 0; i < 200; i++) {
      expect(isLedgerId(randomUUID())).toBe(true);
      expect(isLedgerId(newRowId())).toBe(true);
    }
  });

  it.each(REFUSED)("refuses %s in both places", (_name, id) => {
    const l = ledger();
    expect(() => l.record("fee_invoice", id as string)).toThrow(/malformed id for fee_invoice/);
    expect(l.ids("fee_invoice")).toEqual([]);
    expect(validateLedgerFile(file(id))).toEqual({ error: "bad ids for fee_invoice" });
  });
});
