import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import Decimal from "decimal.js";
import { describe, expect, it } from "vitest";
import { canonicalJson, jsonEqual } from "@/lib/json-equal";

/**
 * Change detection must not depend on object key order: Postgres jsonb returns keys shortest first, so the
 * qualification a teacher typed as { degree, subject, institution, year } comes back as { year, degree, subject,
 * institution }. With JSON.stringify that read as "changed" on every save (found on Test 2026-12-05: the
 * teacher-profile audit listed `qualifications` although only `specializations` changed).
 */
describe("jsonEqual", () => {
  it("ignores object key order, at any depth (the jsonb read-back case)", () => {
    const typed = [{ degree: "M.Sc.", subject: "Physics", institution: null, year: 2010 }];
    const fromJsonb = [{ year: 2010, degree: "M.Sc.", subject: "Physics", institution: null }];
    expect(JSON.stringify(typed)).not.toBe(JSON.stringify(fromJsonb)); // the old comparison's false "changed"
    expect(jsonEqual(typed, fromJsonb)).toBe(true);
    expect(jsonEqual({ a: { x: 1, y: [{ p: 1, q: 2 }] } }, { a: { y: [{ q: 2, p: 1 }], x: 1 } })).toBe(true);
  });

  it("still sees real changes: values, array order, added or removed keys, null vs missing", () => {
    expect(jsonEqual({ year: 2010 }, { year: 2011 })).toBe(false);
    expect(jsonEqual(["Physics", "Chemistry"], ["Chemistry", "Physics"])).toBe(false);
    expect(jsonEqual({ a: 1 }, { a: 1, b: 2 })).toBe(false);
    expect(jsonEqual({ a: null }, {})).toBe(false);
    expect(jsonEqual(null, null)).toBe(true);
    expect(jsonEqual(null, undefined)).toBe(false);
  });

  it("keeps JSON.stringify semantics for toJSON values and undefined members", () => {
    expect(jsonEqual({ d: new Date("2026-01-01T00:00:00Z") }, { d: "2026-01-01T00:00:00.000Z" })).toBe(true);
    expect(jsonEqual({ v: new Decimal("12.50") }, { v: "12.5" })).toBe(true); // decimal.js toJSON
    expect(jsonEqual({ a: 1, b: undefined }, { a: 1 })).toBe(true);
    expect(canonicalJson({ b: 1, a: 2 })).toBe('{"a":2,"b":1}');
  });

  it("no module compares JSON.stringify outputs for equality any more (use jsonEqual)", () => {
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const p = join(dir, name);
        if (statSync(p).isDirectory()) walk(p);
        else if (/\.tsx?$/.test(name) && /JSON\.stringify\([^)]*\)\s*[!=]==\s*JSON\.stringify\(/.test(readFileSync(p, "utf8"))) offenders.push(p);
      }
    };
    for (const d of ["src/modules", "src/lib", "src/app"]) walk(d);
    expect(offenders).toEqual([]);
  }, 30_000); // reads every source file: ~2 s alone, past the 5 s default when the whole suite runs in parallel
});
