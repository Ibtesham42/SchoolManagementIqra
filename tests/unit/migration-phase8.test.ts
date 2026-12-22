import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";

/** Offline review guard for migration 20261216000000 (Phase 8A-M2 public website CMS; PHASE_8_MIGRATION_REVIEW.md). */
const NAME = "20261216000000_phase8_cms";
const sql = readFileSync(new URL(`../../prisma/migrations/${NAME}/migration.sql`, import.meta.url), "utf8");
const code = sql
  .split("\n")
  .filter((l) => !l.trim().startsWith("--"))
  .join("\n");
const TABLES = ["cms_page", "cms_section", "cms_post", "cms_download", "cms_gallery_album", "cms_gallery_image", "cms_menu_item", "admission_enquiry"];

describe("migration 20261216000000 — public website CMS (static review)", () => {
  it("one transaction with a lock timeout; marked for review; after 7F (Phase 9 follows it)", () => {
    expect(code.trimStart().startsWith("BEGIN;")).toBe(true);
    expect(code.trimEnd().endsWith("COMMIT;")).toBe(true);
    expect(code).toContain("SET LOCAL lock_timeout = '5s';");
    expect(sql).toMatch(/Review status: (AWAITING OWNER SQL APPROVAL|SQL approved by the owner \d{4}-\d{2}-\d{2})\./);
    const all = readdirSync(new URL("../../prisma/migrations/", import.meta.url)).filter((n) => /^\d{14}_/.test(n)).sort();
    expect(all.indexOf(NAME)).toBeLessThan(all.indexOf("20261222000000_phase9_assistant"));
    expect(all.indexOf(NAME)).toBeGreaterThan(all.indexOf("20261215000300_phase7f_student_import_window"));
  });

  it("expand-only: exactly the eight new tables; alters only them; no drop / delete / update / trigger / function", () => {
    expect([...code.matchAll(/CREATE TABLE "(\w+)"/g)].map((x) => x[1])).toEqual(TABLES);
    expect([...code.matchAll(/ALTER TABLE "(\w+)"/g)].every((x) => TABLES.includes(x[1]!))).toBe(true);
    expect(code).not.toMatch(/\bDROP\b|\bTRUNCATE\b|\bDELETE FROM\b|\bUPDATE\s+"|CREATE TRIGGER|CREATE FUNCTION|\bINSERT INTO\b/);
  });

  it("foreign keys: actors SET NULL, files RESTRICT, sections cascade with their page", () => {
    const fks = [...code.matchAll(/FOREIGN KEY \("(\w+)"\) REFERENCES "(\w+)"\("id"\) ON DELETE (SET NULL|RESTRICT|CASCADE)/g)].map((m) => `${m[1]}→${m[2]}:${m[3]}`);
    expect(fks.length).toBe(15);
    expect(fks.filter((f) => f.includes('→user:')).every((f) => f.endsWith("SET NULL"))).toBe(true);
    expect(fks.filter((f) => f.includes("→stored_file:")).every((f) => f.endsWith("RESTRICT"))).toBe(true);
    expect(fks).toContain("page_id→cms_page:CASCADE");
    expect(fks).toContain("album_id→cms_gallery_album:RESTRICT");
  });

  it("CHECKs: slugs, publish states, event fields, safe menu links, closed enquiries", () => {
    expect(code.match(/slug ~ '\^\[a-z0-9\]\+\(-\[a-z0-9\]\+\)\*\$'/g)?.length).toBe(3);
    expect(code).toContain("CHECK ((published IS NULL) = (published_at IS NULL)");
    expect(code).toContain("CHECK (status <> 'PUBLISHED' OR (publish_at IS NOT NULL AND published_at IS NOT NULL))");
    expect(code).toContain("ELSE event_starts_at IS NULL AND event_ends_at IS NULL AND event_location IS NULL END");
    expect(code).toContain("CHECK ((href ~ '^/([^/\\\\].*)?$' OR href ~* '^(https://|mailto:|tel:)')");
    expect(code).toContain("CHECK ((status = 'CLOSED') = (closed_at IS NOT NULL))");
    expect(code).toContain(`CREATE UNIQUE INDEX "cms_post_live_slug_key" ON "cms_post"("kind", "slug") WHERE (deleted_at IS NULL);`);
  });

  it("the review packet carries this file's SHA-256", async () => {
    const { createHash } = await import("node:crypto");
    const sha = createHash("sha256").update(readFileSync(new URL(`../../prisma/migrations/${NAME}/migration.sql`, import.meta.url))).digest("hex");
    expect(readFileSync(new URL("../../docs/PHASE_8_MIGRATION_REVIEW.md", import.meta.url), "utf8")).toContain(sha);
  });
});
