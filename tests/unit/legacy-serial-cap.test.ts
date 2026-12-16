import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { LEGACY_SEQ_MAX } from "@/lib/sequence";
import { accessionSeqOf } from "@/modules/library/library-rules";

/**
 * Phase 7 closure: every import that raises a shared counter from legacy numbers refuses a serial above
 * LEGACY_SEQ_MAX (review 7F-M2 M1) — a typo must never push a counter to the int4 limit and block new numbers.
 */
describe("legacy serial cap on every counter-raising import", () => {
  it("a huge legacy accession number parses above the cap (so the guard applies)", () => {
    expect(accessionSeqOf("ACC/1999999999", "ACC/{SEQ:5}", null)! > LEGACY_SEQ_MAX).toBe(true);
  });
  const cases: [string, string][] = [
    ["src/modules/library/catalogue.service.ts", "reserveLegacyTx"],
    ["src/modules/students/student-import.service.ts", "LEGACY_SEQ_MAX"],
    ["src/modules/hr/employee-import.service.ts", "LEGACY_SEQ_MAX"],
    ["src/modules/inventory/inventory-import.service.ts", "LEGACY_SEQ_MAX"],
  ];
  for (const [file, anchor] of cases) {
    it(`${file} checks LEGACY_SEQ_MAX before ensureSequenceAtLeast`, () => {
      const src = readFileSync(file, "utf8");
      const from = src.indexOf(anchor);
      expect(from).toBeGreaterThanOrEqual(0);
      const cap = src.indexOf("LEGACY_SEQ_MAX", from);
      expect(cap).toBeGreaterThanOrEqual(0);
      expect(src.indexOf("ensureSequenceAtLeast(tx", cap)).toBeGreaterThan(cap);
    });
  }
});
