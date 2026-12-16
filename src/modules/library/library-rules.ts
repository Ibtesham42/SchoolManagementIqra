/**
 * Phase 7B-M1 — pure library rules (no database, no clock: callers pass `today` in the school time zone).
 * PHASE_7_PLAN O11–O15; owner decisions 2026-12-09:
 *   - L1: a deactivated category can't be given to a book; a book that already has it may keep it.
 *   - L2: no membership table; students borrow with an ACTIVE enrollment in the ACTIVE session; staff only while
 *     employment status is ACTIVE (on-leave staff can't borrow for now); a blocked borrower can't borrow or renew.
 * Loan rules have NO defaults (O15): issuing is refused until the school sets them. Fines default to none (0 = no fines, O11).
 * Dates are school-local `YYYY-MM-DD` strings; fines count calendar days (holidays not excluded, O11).
 */
import Decimal from "decimal.js";
import { Money, round2 } from "@/lib/money";

export type BorrowerKind = "STUDENT" | "EMPLOYEE";
export type LoanRule = { maxOpen: number; loanDays: number; renewals: number };
export type FineRule = { perDay: string; graceDays: number; cap: string | null };

const ISO = /^\d{4}-\d{2}-\d{2}$/;
function parseIso(date: string): number {
  const t = Date.parse(`${date}T00:00:00.000Z`);
  if (!ISO.test(date) || Number.isNaN(t)) throw new RangeError("date must be YYYY-MM-DD");
  return t;
}

/** Whole calendar days from `from` to `to` (negative when `to` is earlier). */
export const daysBetween = (from: string, to: string): number => Math.round((parseIso(to) - parseIso(from)) / 86_400_000);

/** `YYYY-MM-DD` + n calendar days (UTC arithmetic on a date-only value: no time-zone drift). */
export function addDays(date: string, n: number): string {
  const d = new Date(parseIso(date));
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export const dueDate = (issuedOn: string, rule: LoanRule): string => addDays(issuedOn, rule.loanDays);

/** Days past the due date at `on` (return date, or today for an open loan); 0 when not late. */
export const daysLate = (dueOn: string, on: string): number => Math.max(0, daysBetween(dueOn, on));

/**
 * Overdue fine (O11): per day after the grace days, capped. `null` = no fine (on time, inside grace, or the school
 * charges none). Money in decimal.js, rounded to 2 places.
 */
export function overdueFine(late: number, rule: FineRule): Decimal | null {
  const perDay = new Money(rule.perDay);
  const chargeable = Math.max(0, late - rule.graceDays);
  if (chargeable === 0 || perDay.lte(0)) return null;
  let amount = perDay.times(chargeable);
  if (rule.cap !== null && amount.gt(rule.cap)) amount = new Money(rule.cap);
  const r = round2(amount);
  return r.gt(0) ? r : null;
}

/** Replacement charge for a lost / damaged copy (O13): the entered amount, else the copy's recorded price; null = none. */
export function replacementCharge(entered: string | null, price: Decimal.Value | null): Decimal | null {
  const v = entered !== null && entered.trim() !== "" ? new Money(entered) : price !== null ? new Money(price) : null;
  return v && v.gt(0) ? round2(v) : null;
}

export type BorrowerFacts =
  | { kind: "STUDENT"; enrollmentStatus: "ACTIVE" | "PROMOTED" | "DETAINED" | "LEFT" | null; sessionStatus: "PLANNED" | "ACTIVE" | "CLOSED" | null; deleted: boolean }
  | { kind: "EMPLOYEE"; employmentStatus: "ACTIVE" | "ON_LEAVE" | "RESIGNED" | "TERMINATED" | "RETIRED"; deleted: boolean };

/** L2: who may borrow. A message for the desk, or null. */
export function borrowerProblem(b: BorrowerFacts): string | null {
  if (b.deleted) return "This borrower's record has been removed.";
  if (b.kind === "STUDENT") {
    if (b.sessionStatus !== "ACTIVE" || b.enrollmentStatus !== "ACTIVE") return "Only students enrolled in the current session can borrow.";
    return null;
  }
  if (b.employmentStatus !== "ACTIVE") return b.employmentStatus === "ON_LEAVE" ? "Staff on leave can't borrow books for now." : "Only current staff can borrow.";
  return null;
}

/**
 * Whether `count` more copies may be issued now. Checked again under the borrower lock in the issue transaction
 * (two desks can't push a borrower past the limit, ADR-053); a live block refuses (L2).
 */
export function issueProblem(input: { rule: LoanRule | null; openLoans: number; count: number; blocked: boolean; overdueOpen: number }): string | null {
  if (input.blocked) return "This borrower is blocked from borrowing.";
  if (!input.rule) return "Set the library loan rules for this kind of borrower first.";
  if (input.count < 1) return "Choose at least one copy.";
  if (input.openLoans + input.count > input.rule.maxOpen) {
    const left = Math.max(0, input.rule.maxOpen - input.openLoans);
    return left === 0 ? `This borrower already has ${input.openLoans} book(s), the most allowed.` : `This borrower can take ${left} more book(s) now.`;
  }
  return null;
}

/**
 * Renewal (O15): an open loan, not overdue, under the renewal limit, borrower not blocked. The new due date counts the
 * loan days from today (never earlier than the current due date).
 */
export function renewal(input: { rule: LoanRule | null; renewals: number; dueOn: string; returnedOn: string | null; today: string; blocked: boolean }): { ok: true; dueOn: string } | { ok: false; problem: string } {
  if (input.returnedOn !== null) return { ok: false, problem: "This book has already been returned." };
  if (input.blocked) return { ok: false, problem: "This borrower is blocked from borrowing." };
  if (!input.rule) return { ok: false, problem: "Set the library loan rules for this kind of borrower first." };
  if (input.renewals >= input.rule.renewals) return { ok: false, problem: input.rule.renewals === 0 ? "Renewals are not allowed." : "This loan has been renewed the most times allowed." };
  if (daysLate(input.dueOn, input.today) > 0) return { ok: false, problem: "An overdue book can't be renewed. Return it first." };
  const next = addDays(input.today, input.rule.loanDays);
  return { ok: true, dueOn: next > input.dueOn ? next : input.dueOn };
}

/** L1: may a book get (or keep) this category? */
export function categoryProblem(next: { id: string; isActive: boolean }, currentCategoryId: string | null): string | null {
  if (next.isActive || next.id === currentCategoryId) return null;
  return "This category is no longer in use. Choose an active category.";
}

/** Case- and spacing-insensitive key for titles and category names. */
export const nameKeyOf = (s: string): string => s.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();

/** ISBN-10 / ISBN-13 with a valid check digit, canonical (digits, final X upper case); null when invalid. */
export function canonicalIsbn(input: string): string | null {
  const s = input.replace(/[\s-]/g, "").toUpperCase();
  if (/^\d{9}[\dX]$/.test(s)) {
    const sum = [...s].reduce((a, c, i) => a + (c === "X" ? 10 : Number(c)) * (10 - i), 0);
    return sum % 11 === 0 ? s : null;
  }
  if (/^97[89]\d{10}$/.test(s)) {
    const sum = [...s].reduce((a, c, i) => a + Number(c) * (i % 2 === 0 ? 1 : 3), 0);
    return sum % 10 === 0 ? s : null;
  }
  return null;
}

// ─── Accession numbers (O14) ──────────────────────────────────────────────────────────────────────────────────────

/** Used when `idFormats.libraryAccession` is not set: a plain running number, "00001". */
export const DEFAULT_ACCESSION_FORMAT = "{SEQ:5}";
export const ACCESSION_SEQUENCE = "library_accession";
/** Accession numbers are permanent labels on the book: never reset by year or session (only {CODE} and {SEQ}). */
export function accessionFormatProblem(format: string): string | null {
  const seq = (format.match(/\{SEQ(?::\d+)?\}/g) ?? []).length;
  if (seq !== 1) return "must contain exactly one {SEQ} or {SEQ:n}";
  const rest = format.replace(/\{SEQ(?::\d+)?\}|\{CODE\}/g, "");
  if (/[{}]/.test(rest)) return "may use only {CODE} and {SEQ}";
  return null;
}

/** Canonical accession number as typed for a legacy copy: trimmed, upper case, inner spaces removed; null if unusable. */
export function canonicalAccession(input: string): string | null {
  const s = input.normalize("NFKC").trim().toUpperCase().replace(/\s+/g, "");
  return /^[A-Z0-9][A-Z0-9/.-]{0,19}$/.test(s) ? s : null;
}

/**
 * The running number inside an accession number that the format would have produced, or null when the number does not
 * follow the format (a legacy number like "R/12" under "{SEQ:5}"). Used to move the counter past imported numbers so
 * the next generated number never collides (ensureSequenceAtLeast).
 */
export function accessionSeqOf(accessionNo: string, format: string, code: string | null): number | null {
  const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\/-]/g, "\\$&");
  let pattern = "";
  let rest = format;
  while (rest.length) {
    const m = /\{SEQ(?::\d+)?\}|\{CODE\}/.exec(rest);
    if (!m) {
      pattern += esc(rest.toUpperCase());
      break;
    }
    pattern += esc(rest.slice(0, m.index).toUpperCase());
    if (m[0] === "{CODE}") {
      if (!code) return null;
      pattern += esc(code.toUpperCase());
    } else pattern += "(\\d+)";
    rest = rest.slice(m.index + m[0].length);
  }
  const hit = new RegExp(`^${pattern}$`).exec(accessionNo);
  if (!hit) return null;
  const n = Number(hit[1]);
  return Number.isSafeInteger(n) && n > 0 && n <= 2_147_483_647 ? n : null;
}
