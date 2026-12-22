import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/** Offline review guard for migrations 20261210000000 + 20261210000100 (Phase 7B-M1, PHASE_7_PLAN.md §5 migration F). */
const read = (dir: string) => readFileSync(new URL(`../../prisma/migrations/${dir}/migration.sql`, import.meta.url), "utf8");
const codeOf = (sql: string) =>
  sql
    .split("\n")
    .filter((l) => !l.trim().startsWith("--"))
    .join("\n");
const enumSql = read("20261210000000_phase7b_library_charge_source");
const sql = read("20261210000100_phase7b_library");
const enumCode = codeOf(enumSql);
const code = codeOf(sql);

const TABLES = ["library_category", "library_book", "library_copy", "library_loan", "library_fine", "library_borrower_block"];

describe("migration 20261210000000 — LIBRARY charge source (static review)", () => {
  it("only adds the enum value, in its own transaction (it can't be used where it is added)", () => {
    expect(enumCode.trim()).toBe(`BEGIN;\nSET LOCAL lock_timeout = '5s';\nALTER TYPE "FeeChargeSource" ADD VALUE 'LIBRARY';\nCOMMIT;`);
    expect(enumSql).toMatch(/Review status: (AWAITING OWNER SQL APPROVAL|SQL approved by the owner \d{4}-\d{2}-\d{2})\./);
    expect(code).not.toContain("ALTER TYPE");
  });
});

describe("migration 20261210000100 — library (static review)", () => {
  it("one transaction with a lock timeout; marked for review; sorts after the enum migration and every transport migration", () => {
    expect(code.trimStart().startsWith("BEGIN;")).toBe(true);
    expect(code.trimEnd().endsWith("COMMIT;")).toBe(true);
    expect(code).toContain("SET LOCAL lock_timeout = '5s';");
    expect(sql).toMatch(/Review status: (AWAITING OWNER SQL APPROVAL|SQL approved by the owner \d{4}-\d{2}-\d{2})\./);
    expect(["20261207000000_phase7a_staff_alert_marker", "20261210000000_phase7b_library_charge_source", "20261210000100_phase7b_library"].toSorted()).toEqual([
      "20261207000000_phase7a_staff_alert_marker",
      "20261210000000_phase7b_library_charge_source",
      "20261210000100_phase7b_library",
    ]);
  });

  it("expand-only: six new tables; existing tables get only new FKs pointing at them and one partial unique index", () => {
    expect(code).not.toMatch(/\bDROP\s+(?:TABLE|TYPE|INDEX|CONSTRAINT|COLUMN|DEFAULT|NOT NULL|SCHEMA|VIEW|FUNCTION|TRIGGER)\b|\bRENAME\b|\bTRUNCATE\s+(?:TABLE\s+)?"|\bDELETE\s+FROM\b|\bUPDATE\s+"|\bINSERT\s+INTO\b|ALTER COLUMN|ADD COLUMN|NOT VALID|CONCURRENTLY/i);
    expect([...code.matchAll(/CREATE TABLE "([a-z_]+)"/g)].map((m) => m[1])).toEqual(TABLES);
    expect([...new Set([...code.matchAll(/ALTER TABLE "([a-z_]+)"/g)].map((m) => m[1]))].every((t) => TABLES.includes(t))).toBe(true);
    const indexed = [...code.matchAll(/CREATE (?:UNIQUE )?INDEX "([a-z_]+)" ON "([a-z_]+)"/g)].filter((m) => !TABLES.includes(m[2]!));
    expect(indexed.map((m) => m[1])).toEqual(["student_fee_charge_library_fine_key"]);
    // Six triggers: two on library_fine (new); on student_fee_charge (existing) three row triggers firing only for LIBRARY
    // rows (old or new) and one TRUNCATE guard that refuses only while LIBRARY rows exist.
    expect([...code.matchAll(/CREATE TRIGGER "([a-z_]+)" [^;]*? ON "([a-z_]+)"/g)].map((m) => [m[1], m[2]])).toEqual([
      ["library_fine_guard", "library_fine"],
      ["library_fine_truncate_guard", "library_fine"],
      ["library_fee_charge_insert_guard", "student_fee_charge"],
      ["library_fee_charge_update_guard", "student_fee_charge"],
      ["library_fee_charge_delete_guard", "student_fee_charge"],
      ["library_fee_charge_truncate_guard", "student_fee_charge"],
    ]);
    expect(code).toContain(`CREATE TRIGGER "library_fee_charge_delete_guard" BEFORE DELETE ON "student_fee_charge"
  FOR EACH ROW WHEN (OLD."source" = 'LIBRARY') EXECUTE FUNCTION "library_fee_charge_no_delete"();`);
    expect(code).toContain(`CREATE TRIGGER "library_fee_charge_truncate_guard" BEFORE TRUNCATE ON "student_fee_charge"
  FOR EACH STATEMENT EXECUTE FUNCTION "library_fee_charge_no_truncate"();`);
    expect(code).toContain(`CREATE TRIGGER "library_fine_truncate_guard" BEFORE TRUNCATE ON "library_fine"`);
    expect(code).toContain(`CREATE TRIGGER "library_fine_guard" BEFORE INSERT OR UPDATE OR DELETE ON "library_fine"`);
    expect(code).toContain(`CREATE TRIGGER "library_fee_charge_insert_guard" BEFORE INSERT ON "student_fee_charge"
  FOR EACH ROW WHEN (NEW."source" = 'LIBRARY') EXECUTE FUNCTION "library_fee_charge_guard"();`);
    expect(code).toContain(`CREATE TRIGGER "library_fee_charge_update_guard" BEFORE UPDATE OF "source", "source_ref", "student_id", "amount", "deleted_at" ON "student_fee_charge"
  FOR EACH ROW WHEN (OLD."source" = 'LIBRARY' OR NEW."source" = 'LIBRARY') EXECUTE FUNCTION "library_fee_charge_guard"();`);
  });

  it("the invariants live in the database", () => {
    // One open loan per copy; one active block per borrower; one live fee charge per fine; one fine per kind per loan.
    expect(code).toContain(`CREATE UNIQUE INDEX "library_loan_open_copy_key" ON "library_loan"("copy_id") WHERE (returned_on IS NULL);`);
    expect(code).toContain(`CREATE UNIQUE INDEX "library_block_active_student_key" ON "library_borrower_block"("student_id") WHERE (lifted_at IS NULL);`);
    expect(code).toContain(`CREATE UNIQUE INDEX "library_block_active_employee_key" ON "library_borrower_block"("employee_id") WHERE (lifted_at IS NULL);`);
    expect(code).toContain(`CREATE UNIQUE INDEX "student_fee_charge_library_fine_key" ON "student_fee_charge"("source_ref") WHERE (source = 'LIBRARY'::"FeeChargeSource") AND (deleted_at IS NULL);`);
    expect(code).toContain(`CREATE UNIQUE INDEX "library_fine_loan_id_kind_key" ON "library_fine"("loan_id", "kind");`);
    expect(code).toContain(`CREATE UNIQUE INDEX "library_copy_accession_no_key" ON "library_copy"("accession_no");`);
    expect(code).toContain(`CREATE UNIQUE INDEX "library_category_name_key_key" ON "library_category"("name_key");`);
  });

  it("records are never deleted from under a loan, fine, block or book; actor FKs only SET NULL", () => {
    for (const fk of [
      `"library_book_category_id_fkey" FOREIGN KEY ("category_id") REFERENCES "library_category"("id") ON DELETE RESTRICT`,
      `"library_copy_book_id_fkey" FOREIGN KEY ("book_id") REFERENCES "library_book"("id") ON DELETE RESTRICT`,
      `"library_loan_copy_id_fkey" FOREIGN KEY ("copy_id") REFERENCES "library_copy"("id") ON DELETE RESTRICT`,
      `"library_loan_student_id_fkey" FOREIGN KEY ("student_id") REFERENCES "student"("id") ON DELETE RESTRICT`,
      `"library_loan_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "employee"("id") ON DELETE RESTRICT`,
      `"library_loan_academic_session_id_fkey" FOREIGN KEY ("academic_session_id") REFERENCES "academic_session"("id") ON DELETE RESTRICT`,
      `"library_fine_loan_id_fkey" FOREIGN KEY ("loan_id") REFERENCES "library_loan"("id") ON DELETE RESTRICT`,
      `"library_borrower_block_student_id_fkey" FOREIGN KEY ("student_id") REFERENCES "student"("id") ON DELETE RESTRICT`,
      `"library_borrower_block_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "employee"("id") ON DELETE RESTRICT`,
    ])
      expect(code).toContain(fk);
    const actors = [...code.matchAll(/FOREIGN KEY \("[a-z_]+"\) REFERENCES "user"\("id"\) ON DELETE (\w+ ?\w*)/g)].map((m) => m[1]);
    expect(actors).toHaveLength(5);
    for (const a of actors) expect(a).toBe("SET NULL");
  });

  it("money is numeric(12,2); dates are date; no float columns", () => {
    expect(code).toContain(`"amount" DECIMAL(12,2) NOT NULL`);
    expect(code).toContain(`"price" DECIMAL(12,2),`);
    expect(code).not.toMatch(/DOUBLE PRECISION|\bREAL\b|\bFLOAT/i);
    for (const c of [`"issued_on" DATE NOT NULL`, `"due_on" DATE NOT NULL`, `"returned_on" DATE,`, `"acquired_on" DATE,`]) expect(code).toContain(c);
  });

  it("24 hand-written CHECKs: borrower XOR, loan dates, fine states, block history", () => {
    const checks = [...code.matchAll(/ADD CONSTRAINT "([a-z_]+)" CHECK/g)].map((m) => m[1]);
    expect(checks).toHaveLength(24);
    expect(new Set(checks).size).toBe(24);
    // SETTLED iff a non-blank note; WAIVED iff waived_at and a non-blank reason; actors only with their event.
    expect(code).toContain(`CHECK (("status" = 'SETTLED') = ("settled_note" IS NOT NULL) AND ("settled_note" IS NULL OR btrim("settled_note") <> ''))`);
    expect(code).toContain(`CHECK (("status" = 'WAIVED') = ("waived_at" IS NOT NULL) AND ("status" = 'WAIVED') = ("waive_reason" IS NOT NULL)`);
    expect(code).toContain(`AND ("waive_reason" IS NULL OR btrim("waive_reason") <> '') AND ("waived_by_id" IS NULL OR "status" = 'WAIVED'))`);
    expect(code).toContain(`CHECK ("returned_by_id" IS NULL OR "returned_on" IS NOT NULL)`);
    expect(code).toContain(`AND ("lifted_at" IS NULL OR "lifted_at" >= "blocked_at") AND ("lifted_by_id" IS NULL OR "lifted_at" IS NOT NULL))`);
    expect(code).toContain(`("borrower_kind" = 'STUDENT' AND "student_id" IS NOT NULL AND "employee_id" IS NULL) OR`);
    expect(code).toContain(`CHECK ("due_on" >= "issued_on" AND ("returned_on" IS NULL OR "returned_on" >= "issued_on"))`);
    expect(code).toContain(`CHECK ("amount" > 0)`);
    expect(code).toContain(`CHECK (("lifted_at" IS NULL) = ("lift_reason" IS NULL)`);
  });

  it("revision 3: the fine <-> charge link is source_ref only; lifecycle, source and locking are guarded in the database", () => {
    expect(code).not.toContain("fee_charge_id");
    // Allowed transitions, and who may be CHARGED / SETTLED.
    expect(code).toContain(`IF NEW."status" <> 'OPEN' THEN`);
    expect(code).toContain(`IF NOT ((OLD."status" = 'OPEN' AND NEW."status" IN ('CHARGED', 'WAIVED', 'SETTLED'))
      OR (OLD."status" = 'CHARGED' AND NEW."status" = 'WAIVED')) THEN`);
    expect(code).toContain(`IF NEW."status" = 'CHARGED' AND (borrower <> 'STUDENT' OR live_charges <> 1) THEN`);
    expect(code).toContain(`IF NEW."status" = 'SETTLED' AND borrower <> 'EMPLOYEE' THEN`);
    expect(code).toContain(`IF NEW."status" = 'WAIVED' THEN
    IF live_charges <> 0 THEN`);
    // Waiver before invoicing only: no charge of the fine (live or soft-deleted) on an invoice that is not CANCELLED.
    expect(code).toContain(`WHERE c."source" = 'LIBRARY' AND c."source_ref" = NEW."id" AND v."status" <> 'CANCELLED') THEN`);
    // Amount fixed once a live charge exists; never deleted once it has charges; READ COMMITTED for the re-reads.
    expect(code).toContain(`NOT (OLD."status" = 'OPEN' AND NEW."status" = 'OPEN' AND live_charges = 0)`);
    expect(code).toContain(`IF EXISTS (SELECT 1 FROM "student_fee_charge" c WHERE c."source" = 'LIBRARY' AND c."source_ref" = OLD."id") THEN`);
    expect(code).toContain(`AND current_setting('transaction_isolation') <> 'read committed' THEN`);
    // The charge guard: no source change to or from LIBRARY; fine, student, amount frozen; the FINE ROW is locked.
    expect(code).toContain(`IF NEW."source" IS DISTINCT FROM OLD."source" THEN`);
    expect(code).toContain(`IF NEW."source_ref" IS DISTINCT FROM OLD."source_ref" OR NEW."student_id" IS DISTINCT FROM OLD."student_id"
        OR NEW."amount" IS DISTINCT FROM OLD."amount" THEN`);
    expect(code).toContain(`FROM "library_fine" f WHERE f."id" = NEW."source_ref" FOR UPDATE;`);
    expect(code).toContain(`IF NOT FOUND OR fine_status NOT IN ('OPEN', 'CHARGED') OR fine_amount <> NEW."amount"
        OR loan_kind <> 'STUDENT' OR loan_student IS DISTINCT FROM NEW."student_id" THEN`);
    // Rule breaks are check_violation; deleting history is restrict_violation.
    const codes = [...code.matchAll(/ERRCODE = '(\w+)'/g)].map((m) => m[1]);
    expect(new Set(codes)).toEqual(new Set(["check_violation", "restrict_violation"]));
    expect(codes.filter((c) => c === "restrict_violation")).toHaveLength(4);
    // The physical-delete maintenance switch: read only by the guard, transaction-local, and never set by app code.
    expect(code).toContain(`IF current_setting('school_erp.allow_library_charge_delete', true) IS DISTINCT FROM 'on' THEN`);
    expect(code).toContain(`PERFORM 1 FROM "library_fine" f WHERE f."id" = OLD."source_ref" FOR UPDATE;`);
  });

  it("the LIBRARY delete switch appears in no application code or script (only migrations and tests)", () => {
    const hits: string[] = [];
    const walk = (dir: string) => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, e.name);
        if (e.isDirectory()) {
          if (e.name !== "generated" && e.name !== "node_modules") walk(full);
        } else if (/\.(ts|tsx|js|mjs|cjs|sql)$/.test(e.name) && readFileSync(full, "utf8").includes("allow_library_charge_delete")) hits.push(full);
      }
    };
    for (const d of ["src", "scripts"]) walk(fileURLToPath(new URL(`../../${d}`, import.meta.url)));
    expect(hits).toEqual([]);
  }, 30_000); // walks every file under src/ and scripts/: slow on a loaded Windows disk

  it("regression (revision 5): the maintenance switch permits only a row DELETE of a LIBRARY charge, never TRUNCATE", () => {
    const fn = (name: string) => {
      const m = new RegExp(`CREATE FUNCTION "${name}"\\(\\) RETURNS trigger LANGUAGE plpgsql AS \\$\\$([\\s\\S]*?)\\$\\$;`).exec(code);
      expect(m, name).not.toBeNull();
      return m![1]!;
    };
    // Exactly one function reads the switch: the row-DELETE guard.
    const switchName = "school_erp.allow_library_charge_delete";
    const functions = [...code.matchAll(/CREATE FUNCTION "([a-z_]+)"/g)].map((m) => m[1]!);
    expect(functions.filter((f) => fn(f).includes(switchName))).toEqual(["library_fee_charge_no_delete"]);
    // The row-DELETE guard refuses any use other than a row-level DELETE BEFORE it looks at the switch.
    const del = fn("library_fee_charge_no_delete");
    expect(del.indexOf(`IF TG_OP <> 'DELETE' OR TG_LEVEL <> 'ROW' THEN`)).toBeGreaterThan(-1);
    expect(del.indexOf(`IF TG_OP <> 'DELETE' OR TG_LEVEL <> 'ROW' THEN`)).toBeLessThan(del.indexOf(switchName));
    expect(del).not.toContain("TRUNCATE");
    expect(del).toContain(`PERFORM 1 FROM "library_fine" f WHERE f."id" = OLD."source_ref" FOR UPDATE;`);
    // It is attached only as a row-level BEFORE DELETE trigger on LIBRARY rows.
    expect([...code.matchAll(/CREATE TRIGGER "([a-z_]+)" ([^;]*?)EXECUTE FUNCTION "library_fee_charge_no_delete"\(\);/g)].map((m) => [m[1], m[2]!.replace(/\s+/g, " ").trim()])).toEqual([
      ["library_fee_charge_delete_guard", `BEFORE DELETE ON "student_fee_charge" FOR EACH ROW WHEN (OLD."source" = 'LIBRARY')`],
    ]);
    // The TRUNCATE guard has its own function, never reads the switch and refuses whenever any LIBRARY row exists.
    const trunc = fn("library_fee_charge_no_truncate");
    expect(trunc).not.toContain(switchName);
    expect(trunc).not.toContain("current_setting");
    expect(trunc).toContain(`IF EXISTS (SELECT 1 FROM "student_fee_charge" c WHERE c."source" = 'LIBRARY') THEN`);
    expect(fn("library_fine_no_truncate")).not.toContain(switchName);
  });
});
