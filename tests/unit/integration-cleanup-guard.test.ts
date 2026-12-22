import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Integration-test cleanup remediation (owner-approved plan 2026-12-20): a converted suite may delete only by exact id.
 * This scans the source of every converted suite and the shared cleanup helpers and refuses any delete whose
 * criteria could reach rows the run did not create: prefix / pattern / range filters, relation filters, OR, an empty
 * filter, or school-wide keys (session, month, date). Suites not yet converted are listed below and shrink to zero as
 * the remediation proceeds; a NEW integration suite is checked automatically.
 */
const DIR = join(__dirname, "..", "integration");

/** Not converted yet (remediation steps 3-5). Remove a file from this list in the same change that converts it. */
const NOT_YET_CONVERTED = new Set<string>([]);
/** Shared helpers still holding prefix-based functions (none left: every helper file is checked in full). */
const LEGACY_HELPER_FUNCTIONS: Record<string, string[]> = {};

/**
 * Refusal probes: a TRUNCATE whose only purpose is to prove a database guard refuses it. Allowed ONLY as listed here
 * (exact file, exact statement) and only in the form `await tx.$executeRaw\`TRUNCATE <table>\`; throw new Error(` inside a
 * transaction, so even if the guard ever failed to refuse, the transaction rolls back and nothing is removed.
 */
const REFUSAL_PROBES: Record<string, string[]> = { "library-db-guards.test.ts": ["TRUNCATE library_fine"] };
/** The rolled-back form a listed probe must take. */
const probeForm = (stmt: string) => new RegExp(`await tx\\.\\$executeRaw\`${stmt}\`;\\s*throw new Error\\(`);

/** Criteria that may never appear inside a delete in a converted file. */
const FORBIDDEN: [RegExp, string][] = [
  [/\bstartsWith\b/, "prefix filter (startsWith)"],
  [/\bendsWith\b/, "suffix filter (endsWith)"],
  [/\bcontains\b/, "substring filter (contains)"],
  [/\bmode:\s*["']insensitive/, "case-insensitive match"],
  [/\b(?:gte|lte|gt|lt)\s*:/, "range filter (gte / lte / gt / lt)"],
  [/\b(?:OR|NOT)\s*:/, "OR / NOT filter"],
  [/\b(?:some|every|none|is|isNot)\s*:/, "relation filter"],
  [/\bacademicSessionId\b|\bacademic_session_id\b/, "session-wide criterion"],
  [/\b(?:month|date|onDate|fromDate|toDate)\s*:/, "date / month criterion"],
  [/\bLIKE\b|\bILIKE\b|\bSIMILAR TO\b|~\*?\s*'/i, "SQL pattern"],
  [/>=|<=|\bBETWEEN\b/i, "SQL range"],
];

/** Every delete call in `src`: its text from the call to the matching close paren. */
function deleteCalls(src: string): { at: number; text: string }[] {
  const out: { at: number; text: string }[] = [];
  const re = /\.(deleteMany|delete)\s*\(|\bDELETE\s+FROM\b|\bTRUNCATE\b/g;
  for (let m = re.exec(src); m; m = re.exec(src)) {
    if (!m[0].startsWith(".")) {
      const end = src.indexOf("`", m.index);
      out.push({ at: m.index, text: src.slice(m.index, end === -1 ? undefined : end) });
      continue;
    }
    let depth = 0;
    let i = m.index + m[0].length - 1;
    for (; i < src.length; i++) {
      if (src[i] === "(") depth++;
      else if (src[i] === ")" && --depth === 0) break;
    }
    out.push({ at: m.index, text: src.slice(m.index, i + 1) });
  }
  return out;
}

/** Problems with one file's deletes (legacy helper functions skipped). */
function deleteProblems(src: string, skipFunctions: string[] = [], probes: string[] = []): string[] {
  const skipped: [number, number][] = [];
  for (const name of skipFunctions) {
    const start = src.indexOf(`export async function ${name}(`);
    if (start === -1) continue;
    const next = src.indexOf("\nexport ", start + 1);
    skipped.push([start, next === -1 ? src.length : next]);
  }
  const problems: string[] = [];
  for (const call of deleteCalls(src)) {
    if (skipped.some(([a, b]) => call.at >= a && call.at < b)) continue;
    const line = src.slice(0, call.at).split("\n").length;
    const probe = probes.find((p) => src.startsWith(p + "`", call.at) && probeForm(p).test(src.slice(Math.max(0, call.at - 40), call.at + p.length + 60)));
    if (probe) continue; // a listed refusal probe in its rolled-back form
    if (/\bTRUNCATE\b/.test(call.text)) problems.push(`line ${line}: TRUNCATE`);
    if (/\.deleteMany\s*\(\s*\)/.test(call.text) || /\bwhere:\s*\{\s*\}/.test(call.text)) problems.push(`line ${line}: delete without criteria`);
    for (const [re, what] of FORBIDDEN) if (re.test(call.text)) problems.push(`line ${line}: ${what}`);
    // A SQL DELETE must be by exact ids (`id = ANY(...)`) or exact key pairs (`(a, b) IN (SELECT * FROM unnest(...))`).
    const exactIds = /WHERE\s+(?:"?\w*"?|\$\{\w+\})\s*=\s*ANY\(/.test(call.text);
    const exactPairs = /WHERE\s+\(\$\{\w+\(\w+\)\},\s*\$\{\w+\(\w+\)\}\)\s+IN\s+\(SELECT \* FROM unnest\(|WHERE\s+\([^()]*,[^()]*\)\s+IN\s+\(SELECT \* FROM unnest\(/.test(call.text);
    if (/\bDELETE\s+FROM\b/.test(call.text) && !exactIds && !exactPairs) problems.push(`line ${line}: SQL delete not by exact ids`);
  }
  return problems;
}

describe("integration cleanup guard (exact-id deletes only)", () => {
  const files = readdirSync(DIR).filter((f) => f.endsWith(".ts"));
  const suites = files.filter((f) => f.endsWith(".test.ts")).map((f) => f.replace(/\.test\.ts$/, ""));

  it("the not-yet-converted list names only suites that exist (it can only shrink)", () => {
    expect([...NOT_YET_CONVERTED].filter((s) => !suites.includes(s))).toEqual([]);
  });

  it.each(files.filter((f) => !NOT_YET_CONVERTED.has(f.replace(/\.test\.ts$/, ""))))("%s deletes only by exact id", (file) => {
    const src = readFileSync(join(DIR, file), "utf8");
    expect(deleteProblems(src, LEGACY_HELPER_FUNCTIONS[file] ?? [], REFUSAL_PROBES[file] ?? [])).toEqual([]);
  });

  it("a refusal probe passes only when listed, exact and rolled back", () => {
    const ok = "await tx.$executeRaw`TRUNCATE library_fine`;\n          throw new Error(\"not refused\");";
    expect(deleteProblems(ok, [], ["TRUNCATE library_fine"])).toEqual([]);
    expect(deleteProblems(ok)).toContain("line 1: TRUNCATE"); // not listed
    expect(deleteProblems("await tx.$executeRaw`TRUNCATE library_fine`;\n", [], ["TRUNCATE library_fine"])).toContain("line 1: TRUNCATE"); // no throw: could commit
    expect(deleteProblems("await tx.$executeRaw`TRUNCATE library_loan`; throw new Error(\"x\");", [], ["TRUNCATE library_fine"])).toContain("line 1: TRUNCATE"); // other table
  });

  it("the guard itself catches the patterns it forbids", () => {
    expect(deleteProblems(`await p.user.deleteMany({ where: { username: { startsWith: run } } });`)).toEqual(["line 1: prefix filter (startsWith)"]);
    expect(deleteProblems(`await p.payrollRun.deleteMany({ where: { month: { gte: a, lte: b } } });`)).toEqual(["line 1: range filter (gte / lte / gt / lt)", "line 1: date / month criterion"]);
    expect(deleteProblems(`await p.feeInvoice.deleteMany({ where: { academicSessionId: s } });`)).toEqual(["line 1: session-wide criterion"]);
    expect(deleteProblems(`await p.item.deleteMany({ where: { invoice: { is: { x: 1 } } } });`)).toEqual(["line 1: relation filter"]);
    expect(deleteProblems(`await p.a.deleteMany();\nawait p.b.deleteMany({ where: {} });`)).toEqual(["line 1: delete without criteria", "line 2: delete without criteria"]);
    expect(deleteProblems("await $executeRawUnsafe(`DELETE FROM role WHERE key LIKE 'IT_%'`);")).toEqual(["line 1: SQL pattern", "line 1: SQL delete not by exact ids"]);
    expect(deleteProblems("db.exec(Prisma.sql`DELETE FROM ${t} WHERE \"id\" = ANY(${list}::text[])`)")).toEqual([]);
    expect(deleteProblems(`await p.employee.deleteMany({ where: { id: { in: ids } } });`)).toEqual([]);
    expect(deleteProblems("Prisma.sql`DELETE FROM ${t} WHERE ${c} = ANY(${list}::text[]) RETURNING ${c} AS p`")).toEqual([]);
    expect(deleteProblems("Prisma.sql`DELETE FROM ${t} WHERE (${c1}, ${c2}) IN (SELECT * FROM unnest(${a}::text[], ${b}::text[]))`")).toEqual([]);
    expect(deleteProblems("Prisma.sql`DELETE FROM user_role WHERE role_id IN (SELECT id FROM role)`")).toEqual(["line 1: SQL delete not by exact ids"]);
  });
});
