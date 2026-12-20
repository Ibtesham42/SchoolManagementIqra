import { prisma } from "@/lib/db";
import { RateLimitedError } from "@/lib/errors";
import { hashIdentifier } from "@/lib/crypto";

/**
 * Fixed-window rate limiter. "postgres" works across serverless instances (default);
 * "memory" is for single-process dev only. No paid Redis required.
 */
export interface RateLimitRule {
  name: string;
  limit: number;
  windowSeconds: number;
}

export const RULES = {
  loginPerIp: { name: "login:ip", limit: 20, windowSeconds: 15 * 60 },
  // S-03 (2026-11-10): the old single per-username bucket counted EVERY attempt, so anyone could keep a
  // user out by spending it. Now: every attempt counts per (username, IP) — an attacker elsewhere can't block
  // the user's own address — and only FAILURES count towards a per-username ceiling that bounds distributed
  // guessing. The account lock after 5 failures (auth.service) stays the primary brute-force control.
  loginPerUserIp: { name: "login:user-ip", limit: 10, windowSeconds: 15 * 60 },
  loginFailuresPerUser: { name: "login:user-fail", limit: 30, windowSeconds: 15 * 60 },
  // Current-password checks on the signed-in "change password" form, per user id (S-03: separate from login).
  passwordChange: { name: "password-change", limit: 10, windowSeconds: 15 * 60 },
  passwordReset: { name: "reset", limit: 5, windowSeconds: 60 * 60 },
  resetTokenCheck: { name: "reset-check", limit: 30, windowSeconds: 60 * 60 },
  publicForm: { name: "form", limit: 5, windowSeconds: 60 * 60 },
  chatbot: { name: "chat", limit: 20, windowSeconds: 10 * 60 },
  // Student/admission document uploads (KI-048 route), per signed-in user.
  upload: { name: "upload", limit: 30, windowSeconds: 10 * 60 },
  // Personal-data exports (student CSV), per signed-in user.
  export: { name: "export", limit: 10, windowSeconds: 10 * 60 },
  // Phase 4C-M4: marks import templates, per signed-in user — own bucket so templates don't use up personal-data exports.
  marksTemplate: { name: "marks-template", limit: 30, windowSeconds: 10 * 60 },
  // Phase 7B-M2: the library catalogue import template, per signed-in user.
  libraryTemplate: { name: "library-template", limit: 30, windowSeconds: 10 * 60 },
  // Phase 7F: import templates of the other modules (no data in the file; per signed-in user).
  importTemplate: { name: "import-template", limit: 30, windowSeconds: 10 * 60 },
  // Phase 5B-M2: fee receipt PDFs, per signed-in user (each render is CPU work and bumps the print count; cf. S-21).
  receiptPdf: { name: "receipt-pdf", limit: 60, windowSeconds: 10 * 60 },
  // Phase 5C-M2: fee reconciliation runs (each scans the fee tables), per signed-in user.
  feeReconciliation: { name: "fee-recon", limit: 10, windowSeconds: 10 * 60 },
  // Phase 7A-M6 (KI-117 a): transport charge checks (each dry-runs the charge sync for up to 2,000 students), per user.
  transportReconciliation: { name: "transport-recon", limit: 10, windowSeconds: 10 * 60 },
  // Phase 5C-M3: previous-dues (opening balance) templates, per signed-in user.
  feeTemplate: { name: "fee-template", limit: 30, windowSeconds: 10 * 60 },
  // Phase 6A-M3 (PHASE_6_PLAN.md §2.5): the public /activate form — per client IP and per username; each code also
  // becomes void after 5 wrong dates of birth entered with the right code (activation.service).
  activationPerIp: { name: "activate:ip", limit: 10, windowSeconds: 60 * 60 },
  // Review 6A-M4 L1 (the login model, S-03): every attempt counts per (username, IP); only FAILURES count per username,
  // with a higher ceiling — someone who only knows a parent's mobile number can't keep them out from another address.
  activationPerUserIp: { name: "activate:user-ip", limit: 10, windowSeconds: 60 * 60 },
  activationFailuresPerUser: { name: "activate:user-fail", limit: 30, windowSeconds: 60 * 60 },
  // Phase 6B-M2 (plan §2.5): portal downloads (report-card PDFs, homework attachments), per signed-in family account.
  portalPdf: { name: "portal-pdf", limit: 30, windowSeconds: 10 * 60 },
  // Phase 6C-M1 (plan §2.5): writing notices (new drafts and publications), per signed-in user.
  noticeCompose: { name: "notice-compose", limit: 30, windowSeconds: 60 * 60 },
  // Phase 6C-M3 (plan §2.5): parents' UPI / bank-transfer claims, per signed-in family account.
  paymentClaim: { name: "payment-claim", limit: 5, windowSeconds: 24 * 60 * 60 },
  // Phase 6A-M3: activation slip PDFs (each issues codes and renders), per signed-in office user.
  portalSlips: { name: "portal-slips", limit: 30, windowSeconds: 10 * 60 },
  // Public file route (S-04), per client IP — IN-PROCESS only (hitLocal): it must not touch the database.
  filesPerIp: { name: "files:ip", limit: 120, windowSeconds: 60 },
  // Phase 8A-M1 (ADR-052) — public /verify. In-process per IP BEFORE any database work (hitLocal), plus an in-process
  // ceiling per server instance so a spread-out flood can't spend Neon compute; then the DB bucket per IP for lookups
  // that miss the cache (survives restarts, shared by instances).
  verifyPerIpLocal: { name: "verify:ip-local", limit: 20, windowSeconds: 10 * 60 },
  verifyInstanceLocal: { name: "verify:instance", limit: 300, windowSeconds: 60 },
  verifyPerIp: { name: "verify:ip", limit: 30, windowSeconds: 60 * 60 },
  // Phase 8B-M2: creating CMS posts, downloads and albums, per signed-in user (uploads also count under `upload`).
  cmsWrite: { name: "cms-write", limit: 120, windowSeconds: 60 * 60 },
  // Phase 8C-M2: public post / album detail pages. Lookups that miss the cache (e.g. random slugs) count against an
  // IN-PROCESS ceiling per server instance (hitLocal), so a flood of made-up URLs can't spend Neon compute.
  cmsDetailInstanceLocal: { name: "cms-detail:instance", limit: 300, windowSeconds: 60 },
  // Phase 8C-M3 (P8-O9): the public admission enquiry form. In-process per IP and per instance BEFORE any database
  // work (hitLocal), then `publicForm` (DB bucket, 5 an hour per IP) just before the enquiry is stored.
  enquiryPerIpLocal: { name: "enquiry:ip-local", limit: 10, windowSeconds: 60 * 60 },
  enquiryInstanceLocal: { name: "enquiry:instance", limit: 60, windowSeconds: 60 },
  // 8C security review L-1: a school-wide daily ceiling (DB bucket, all instances), checked after the per-IP bucket, so
  // rotating addresses can't fill the 0.5 GB free-tier database or bury the inbox. Over it → "try again later".
  enquiryGlobalDaily: { name: "enquiry:all", limit: 200, windowSeconds: 24 * 60 * 60 },
} satisfies Record<string, RateLimitRule>;

const memory = new Map<string, { count: number; expiresAt: number }>();

/**
 * Pure: bucket key for a subject in a window. Subjects may be usernames/emails → keyed hash only. An optional
 * qualifier (e.g. the client IP hash) gives one bucket per (subject, qualifier) while keeping the subject's
 * prefix, so every bucket of a subject can be cleared at once (resetSubject).
 */
export function bucketKey(rule: RateLimitRule, subject: string, windowStart: number, qualifier?: string): string {
  return `${subjectPrefix(rule, subject)}${qualifier === undefined ? "" : `${hashIdentifier(`rlq:${qualifier}`)}:`}${windowStart}`;
}

/** Pure: the key prefix shared by every bucket (any qualifier, any window) of a subject. */
export function subjectPrefix(rule: RateLimitRule, subject: string): string {
  return `${rule.name}:${hashIdentifier(`rl:${subject}`)}:`;
}

const windowOf = (rule: RateLimitRule, now = Date.now()) => Math.floor(now / 1000 / rule.windowSeconds) * rule.windowSeconds;

export async function hit(rule: RateLimitRule, subject: string, qualifier?: string): Promise<{ allowed: boolean; remaining: number }> {
  const windowStart = windowOf(rule);
  const key = bucketKey(rule, subject, windowStart, qualifier);
  const expiresAt = new Date((windowStart + rule.windowSeconds) * 1000);

  let count: number;
  if (process.env.RATE_LIMIT_DRIVER === "memory") {
    const entry = memory.get(key);
    count = entry && entry.expiresAt > Date.now() ? entry.count + 1 : 1;
    memory.set(key, { count, expiresAt: expiresAt.getTime() });
  } else {
    const rows = await prisma.$queryRaw<{ count: number }[]>`
      INSERT INTO rate_limit_bucket (key, count, expires_at) VALUES (${key}, 1, ${expiresAt})
      ON CONFLICT (key) DO UPDATE SET count = rate_limit_bucket.count + 1
      RETURNING count`;
    count = rows[0]?.count ?? 1;
  }
  return { allowed: count <= rule.limit, remaining: Math.max(0, rule.limit - count) };
}

export async function enforce(rule: RateLimitRule, subject: string, qualifier?: string): Promise<void> {
  const { allowed } = await hit(rule, subject, qualifier);
  if (!allowed) throw new RateLimitedError();
}

/** Current count of a subject's bucket in this window, WITHOUT counting this call (e.g. failures-only limits). */
export async function peek(rule: RateLimitRule, subject: string, qualifier?: string): Promise<number> {
  const key = bucketKey(rule, subject, windowOf(rule), qualifier);
  if (process.env.RATE_LIMIT_DRIVER === "memory") {
    const entry = memory.get(key);
    return entry && entry.expiresAt > Date.now() ? entry.count : 0;
  }
  const rows = await prisma.$queryRaw<{ count: number }[]>`SELECT count FROM rate_limit_bucket WHERE key = ${key} AND expires_at > now()`;
  return rows[0]?.count ?? 0;
}

/** Refuses when a subject has already reached the limit in this window (the call itself is not counted). */
export async function assertBelowLimit(rule: RateLimitRule, subject: string, qualifier?: string): Promise<void> {
  if ((await peek(rule, subject, qualifier)) >= rule.limit) throw new RateLimitedError();
}

/** Deletes every bucket of a subject for a rule (all qualifiers and windows) — used by admin unlock / resets. */
export async function resetSubject(rule: RateLimitRule, subject: string): Promise<void> {
  const prefix = subjectPrefix(rule, subject);
  if (process.env.RATE_LIMIT_DRIVER === "memory") {
    for (const k of memory.keys()) if (k.startsWith(prefix)) memory.delete(k);
    return;
  }
  await prisma.$executeRaw`DELETE FROM rate_limit_bucket WHERE starts_with(key, ${prefix})`;
}

// ───────────────────────────── In-process limiter (never touches the database) ─────────────────────────────

const local = new Map<string, { count: number; expiresAt: number }>();
export const LOCAL_LIMITER_MAX_KEYS = 10_000;

/**
 * Per-instance fixed-window limiter for public, unauthenticated endpoints that must not reach the database on
 * every request (project security rule; S-04). Bounded memory: expired entries are purged when the map is
 * full, and if it is still full the oldest key is dropped. Limits are per server instance by design.
 */
export function hitLocal(rule: RateLimitRule, subject: string, now = Date.now()): { allowed: boolean; remaining: number } {
  const windowStart = windowOf(rule, now);
  const key = `${rule.name}:${subject}:${windowStart}`;
  const entry = local.get(key);
  const count = entry && entry.expiresAt > now ? entry.count + 1 : 1;
  if (!entry && local.size >= LOCAL_LIMITER_MAX_KEYS) {
    for (const [k, v] of local) if (v.expiresAt <= now) local.delete(k);
    if (local.size >= LOCAL_LIMITER_MAX_KEYS) local.delete(local.keys().next().value!);
  }
  local.set(key, { count, expiresAt: (windowStart + rule.windowSeconds) * 1000 });
  return { allowed: count <= rule.limit, remaining: Math.max(0, rule.limit - count) };
}

/** Test helper: empties the in-process limiter. */
export function resetLocalLimiterForTests(): void {
  local.clear();
}

/** Housekeeping (cron): keeps the table small on Neon's free storage. */
export async function purgeExpiredBuckets(): Promise<number> {
  const { count } = await prisma.rateLimitBucket.deleteMany({ where: { expiresAt: { lt: new Date() } } });
  return count;
}
