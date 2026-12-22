/**
 * Personal-data handling for the public assistant (PHASE_9_PLAN §4). Pure functions, no I/O.
 *
 * The assistant can't reach ERP data at all (ADR-011, lint-enforced). These rules stop a visitor's own personal data
 * from being stored in chat logs or sent to an optional provider, and route personal questions to the portal, where
 * RBAC and child isolation already apply.
 */

/** Placeholders that replace personal identifiers before a question is stored or sent anywhere. */
const RULES: [RegExp, string][] = [
  [/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[email]"],
  // Aadhaar-like: 12 digits, optionally grouped 4-4-4 (checked before phone numbers, which are shorter).
  [/\b\d{4}[\s-]?\d{4}[\s-]?\d{4}\b/g, "[id-number]"],
  // PAN: 5 letters, 4 digits, 1 letter.
  [/\b[A-Z]{5}\d{4}[A-Z]\b/gi, "[id-number]"],
  // Indian mobile numbers, with or without +91 / 0 and separators.
  [/(?:\+91[\s-]?|\b91[\s-]?|\b0|\b)[6-9]\d{4}[\s-]?\d{5}\b/g, "[phone]"],
];

/** The question with emails, phone numbers and ID numbers replaced by placeholders. */
export function redactPersonal(text: string): string {
  let out = text;
  for (const [re, label] of RULES) out = out.replace(re, label);
  return out;
}

/** True when the text contained anything `redactPersonal` replaces. */
export function containsPersonalIdentifier(text: string): boolean {
  return redactPersonal(text) !== text;
}

/**
 * Questions about a specific person's records: the visitor's own child, a named student or staff member, salaries,
 * marks, attendance, dues, passwords. Words are matched as whole words, case-insensitive. Deliberately broad: a false
 * positive costs one polite redirect; a false negative is still harmless (no ERP data is reachable), but the refusal is
 * the clearer answer.
 */
const OWN_RECORD = /\b(my|our)\s+(child|children|son|daughter|kid|ward|wife|husband|salary|payslip|pay\s?slip|fees?\s+(?:due|balance|receipt)|result|results|marks?|attendance|report\s?card|login|password|account)\b/i;
const RECORD_WORDS = /\b(marks?|grades?|result|attendance|absent|fees?\s+(?:due|balance|paid|pending)|dues|salary|salaries|payslip|aadhaar|aadhar|pan\s+(?:no|number|card)|address|phone\s+number|mobile\s+number|date\s+of\s+birth|dob|medical|password|login)\b/i;
const ABOUT_SOMEONE = /\b(of|for|about)\s+(student|teacher|staff|employee|principal|roll\s+(?:no|number)|admission\s+(?:no|number))\b|\b(student|teacher|staff|employee)\s+(?:named|called)\b/i;

const INSTITUTION = new Set(["school", "college", "academy", "institute", "campus", "office", "library", "hostel"]);

export function isPersonalQuestion(text: string): boolean {
  if (OWN_RECORD.test(text)) return true;
  if (RECORD_WORDS.test(text) && (ABOUT_SOMEONE.test(text) || containsPersonalIdentifier(text))) return true;
  // "what is <Name>'s salary / marks / attendance": a capitalised possessive next to a record word. The school or
  // institution itself is not a person ("Demo Public School's fees", "the Academy's address").
  for (const m of text.matchAll(/\b([A-Z][a-z]+)'s\s+(?:marks?|grades?|result|attendance|salary|fees?|phone|address|password)\b/g)) {
    if (!INSTITUTION.has(m[1]!.toLowerCase())) return true;
  }
  return false;
}
