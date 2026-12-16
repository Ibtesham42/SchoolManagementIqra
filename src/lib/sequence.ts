import type { Tx } from "@/lib/db";

/**
 * Concurrency-safe counters (ADR-007). Must be called inside the caller's transaction:
 * the upsert takes a row lock, so concurrent callers serialize, and a rolled-back
 * transaction also rolls back the increment (no duplicates, no gaps from failures).
 */
export async function nextSequence(tx: Tx, key: string): Promise<number> {
  const rows = await tx.$queryRaw<{ value: number }[]>`
    INSERT INTO sequence_counter (key, value, updated_at) VALUES (${key}, 1, now())
    ON CONFLICT (key) DO UPDATE SET value = sequence_counter.value + 1, updated_at = now()
    RETURNING value`;
  const value = rows[0]?.value;
  if (typeof value !== "number") throw new Error(`Sequence ${key} did not return a value`);
  return value;
}

/**
 * Reserve `n` consecutive values in ONE statement (row-locked upsert). Returns the first value; the caller uses
 * first … first + n − 1. Same guarantees as nextSequence (rolled back with the caller's transaction).
 */
export async function nextSequenceBlock(tx: Tx, key: string, n: number): Promise<number> {
  if (!Number.isInteger(n) || n < 1) throw new Error("Sequence block size must be a positive integer");
  const rows = await tx.$queryRaw<{ value: number }[]>`
    INSERT INTO sequence_counter (key, value, updated_at) VALUES (${key}, ${n}, now())
    ON CONFLICT (key) DO UPDATE SET value = sequence_counter.value + ${n}, updated_at = now()
    RETURNING value`;
  const last = rows[0]?.value;
  if (typeof last !== "number") throw new Error(`Sequence ${key} did not return a value`);
  return last - n + 1;
}

/**
 * Moves a counter forward so the next value is greater than `atLeast` (never backwards). For numbers that entered the
 * system without the counter — legacy library accession numbers imported verbatim (O14). Same row lock as
 * nextSequence; rolled back with the caller's transaction.
 */
export async function ensureSequenceAtLeast(tx: Tx, key: string, atLeast: number): Promise<void> {
  if (!Number.isInteger(atLeast) || atLeast < 0 || atLeast > 2_147_483_647) throw new Error("Sequence floor must be an integer from 0 to 2147483647");
  await tx.$executeRaw`
    INSERT INTO sequence_counter (key, value, updated_at) VALUES (${key}, ${atLeast}, now())
    ON CONFLICT (key) DO UPDATE SET value = GREATEST(sequence_counter.value, EXCLUDED.value), updated_at = now()`;
}

export interface FormatTokens {
  code?: string;
  year?: number;
  session?: string;
  className?: string;
}

const TOKEN = /\{(CODE|YYYY|YY|SESSION|CLASS|SEQ(?::(\d+))?)\}/g;

/** Validates that a format contains exactly one {SEQ} token and only known tokens. */
export function validateFormat(format: string): string | null {
  const seqCount = (format.match(/\{SEQ(?::\d+)?\}/g) ?? []).length;
  if (seqCount !== 1) return "Format must contain exactly one {SEQ} or {SEQ:n} token";
  const unknown = format.replace(TOKEN, "").match(/\{[^}]*\}/);
  if (unknown) return `Unknown token ${unknown[0]}`;
  return null;
}

/**
 * Renders e.g. "{CODE}-{YYYY}-{SEQ:4}" → "JNV-2026-0001".
 * Numbers beyond the padding width are never truncated (10000 stays 10000).
 */
export function formatSequence(format: string, seq: number, tokens: FormatTokens): string {
  const error = validateFormat(format);
  if (error) throw new Error(error);
  return format.replace(TOKEN, (_m, name: string, width?: string) => {
    switch (name) {
      case "CODE":
        return required(tokens.code, "CODE");
      case "YYYY":
        return String(required(tokens.year, "YYYY"));
      case "YY":
        return String(required(tokens.year, "YY")).slice(-2);
      case "SESSION":
        return required(tokens.session, "SESSION");
      case "CLASS":
        return required(tokens.className, "CLASS");
      default:
        return String(seq).padStart(width ? Number(width) : 1, "0");
    }
  });
}

/** Counter key covering every token that should reset the counter. */
export function sequenceKey(base: string, format: string, tokens: FormatTokens): string {
  const parts = [base];
  if (/\{YYYY\}|\{YY\}/.test(format)) parts.push(String(tokens.year));
  if (format.includes("{SESSION}")) parts.push(String(tokens.session));
  if (format.includes("{CLASS}")) parts.push(String(tokens.className));
  return parts.length === 1 ? `${base}:all` : parts.join(":");
}

/**
 * Phase 7F (O32, ADR-056): if `value` is a number this format could have generated — for ANY year, session or class —
 * returns its {SEQ} and the tokens it was made with; otherwise null. {CODE} must equal `schoolCode`. The caller raises
 * `sequenceKey(base, format, tokens)` to at least `seq` (`ensureSequenceAtLeast`), so the ERP never produces an imported
 * number again. Matching is case-insensitive (stored numbers are upper case). `known` lists the real class codes /
 * session names: with it, {CLASS} / {SESSION} match only those (longest first), so "{CLASS}{SEQ}" never splits
 * "C0512345" at the wrong place (security review 7F-M1 L1); the token returned is the real value, not the file's case.
 */
/**
 * Review 7F-M2 M1: the largest legacy {SEQ} an import may raise a counter to. A typo such as "EMP-2026-2147483647" would
 * otherwise push the counter to the int4 maximum and block every later number of that key. Imports report a larger value
 * as a row problem.
 */
export const LEGACY_SEQ_MAX = 999_999;

/** Every counter key a legacy number must raise: {YY} is ambiguous between centuries, so both are raised (review L2). */
export function legacyKeys(base: string, format: string, legacy: { tokens: FormatTokens }): string[] {
  const keys = [sequenceKey(base, format, legacy.tokens)];
  if (/\{YY\}/.test(format) && legacy.tokens.year !== undefined) keys.push(sequenceKey(base, format, { ...legacy.tokens, year: legacy.tokens.year - 100 }));
  return keys;
}

export function legacySequenceOf(
  value: string,
  format: string,
  schoolCode: string | null,
  known: { classes?: readonly string[]; sessions?: readonly string[] } = {},
): { seq: number; tokens: FormatTokens } | null {
  if (validateFormat(format)) return null;
  const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
  let pattern = "";
  const groups: ("SEQ" | "YYYY" | "YY" | "SESSION" | "CLASS")[] = [];
  let last = 0;
  for (const m of format.matchAll(TOKEN)) {
    pattern += esc(format.slice(last, m.index));
    last = m.index + m[0].length;
    const name = m[1]!.startsWith("SEQ") ? "SEQ" : (m[1] as "CODE" | "YYYY" | "YY" | "SESSION" | "CLASS");
    if (name === "CODE") {
      if (!schoolCode) return null;
      pattern += esc(schoolCode);
      continue;
    }
    const list = name === "CLASS" ? known.classes : name === "SESSION" ? known.sessions : undefined;
    const alternation = list && list.length ? `(${[...list].sort((a, b) => b.length - a.length).map(esc).join("|")})` : "(.+?)";
    pattern += name === "YYYY" ? "(\\d{4})" : name === "YY" ? "(\\d{2})" : name === "SEQ" ? "(\\d+)" : alternation;
    groups.push(name);
  }
  pattern += esc(format.slice(last));
  const hit = new RegExp(`^${pattern}$`, "i").exec(value);
  if (!hit) return null;
  let seq = 0;
  const tokens: FormatTokens = {};
  groups.forEach((g, i) => {
    const v = hit[i + 1]!;
    if (g === "SEQ") seq = Number(v);
    else if (g === "YYYY") tokens.year = Number(v);
    else if (g === "YY") tokens.year = 2000 + Number(v);
    else if (g === "SESSION") tokens.session = known.sessions?.find((x) => x.toUpperCase() === v.toUpperCase()) ?? v.toUpperCase();
    else tokens.className = known.classes?.find((x) => x.toUpperCase() === v.toUpperCase()) ?? v.toUpperCase();
  });
  return Number.isSafeInteger(seq) && seq > 0 && seq <= 2_147_483_647 ? { seq, tokens } : null;
}

function required<T>(value: T | undefined, token: string): T {
  if (value === undefined || value === null || value === "") throw new Error(`Missing value for {${token}}`);
  return value;
}
