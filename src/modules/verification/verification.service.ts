import { createHash } from "node:crypto";
import { hit, hitLocal, RULES } from "@/lib/rate-limit";
import { TtlCache } from "@/lib/ttl-cache";
import { normalizeVerificationCode } from "@/lib/verification-code";
import { publicCertificateFacts, type PublicCertificateFacts } from "@/modules/certificates/certificates.public";
import { findDocumentByVerificationCode, type GeneratedDocumentKind } from "@/modules/documents/documents.service";
import { getSchoolProfilePublic } from "@/modules/settings/settings.public";

/**
 * Phase 8A-M1 — public document verification (`/verify`, ADR-052; closes KI-037).
 *
 * Unauthenticated by design: possession of the 80-bit code printed on a document is the only credential, and the
 * answer is deliberately minimal — document kind, certificate type + serial (+ duplicate copy), issue date, school name
 * and valid / revoked. Never a name, class, ID, date of birth or any snapshot field; never the document id.
 *
 * Order of work (each step can stop the request before the next, cheaper first):
 *   1. in-process limits per IP and per server instance (no database);
 *   2. format check — a malformed code is answered without any database work;
 *   3. 5-minute in-process cache keyed by a hash of the code (≤ 1,000 entries; not-found answers are cached too);
 *   4. the database rate-limit bucket per IP (only for cache misses), then one indexed lookup.
 * A revocation can take up to the cache lifetime to show (accepted in ADR-052).
 */
export type VerifyOutcome =
  | { status: "valid"; kind: GeneratedDocumentKind; certificate: PublicCertificateFacts | null; issuedOn: string; issuer: string }
  | { status: "revoked" }
  | { status: "not_found" }
  | { status: "invalid" }
  | { status: "rate_limited" };

type Answer = Extract<VerifyOutcome, { status: "valid" | "revoked" | "not_found" }>;

export const VERIFY_CACHE_TTL_MS = 5 * 60 * 1000;
const cache = new TtlCache<Answer>(VERIFY_CACHE_TTL_MS, 1000);
const INSTANCE = "instance";

export type VerifyDeps = {
  findDocument: typeof findDocumentByVerificationCode;
  certificateFacts: typeof publicCertificateFacts;
  schoolProfile: () => Promise<{ name: string; timezone: string }>;
  dbLimit: (ipHash: string) => Promise<boolean>;
  now: () => number;
};

const defaultDeps: VerifyDeps = {
  findDocument: findDocumentByVerificationCode,
  certificateFacts: publicCertificateFacts,
  schoolProfile: getSchoolProfilePublic,
  dbLimit: async (ipHash) => (await hit(RULES.verifyPerIp, ipHash)).allowed,
  now: Date.now,
};

/** Cache key: a plain hash of the normalized code — the cache never holds a code itself. */
export function verifyCacheKey(normalized: string): string {
  return createHash("sha256").update(`verify:${normalized}`).digest("base64url");
}

/** Pure: calendar date in the school's zone — the exact time adds nothing for a verifier. */
export function issuedOnDate(at: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(at);
}

export async function verifyPublicCode(rawCode: string, ipHash: string, deps: VerifyDeps = defaultDeps): Promise<VerifyOutcome> {
  const now = deps.now();
  // 1. No database before these two.
  if (!hitLocal(RULES.verifyPerIpLocal, ipHash, now).allowed) return { status: "rate_limited" };
  if (!hitLocal(RULES.verifyInstanceLocal, INSTANCE, now).allowed) return { status: "rate_limited" };
  // 2.
  const normalized = typeof rawCode === "string" ? normalizeVerificationCode(rawCode) : null;
  if (!normalized) return { status: "invalid" };
  // 3.
  const key = verifyCacheKey(normalized);
  const cached = cache.get(key, now);
  if (cached) return cached;
  // 4.
  if (!(await deps.dbLimit(ipHash))) return { status: "rate_limited" };
  const answer = await lookup(normalized, deps);
  cache.set(key, answer, now);
  return answer;
}

async function lookup(normalized: string, deps: VerifyDeps): Promise<Answer> {
  const doc = await deps.findDocument(normalized);
  if (!doc) return { status: "not_found" };
  if (doc.revokedAt) return { status: "revoked" };
  const [certificate, profile] = await Promise.all([doc.type === "CERTIFICATE" ? deps.certificateFacts(doc.id) : Promise.resolve(null), deps.schoolProfile()]);
  // A CERTIFICATE document whose certificate is not ISSUED (mid-issue) is never presented as valid; a cancelled one has
  // its document revoked and answered above.
  if (doc.type === "CERTIFICATE" && !certificate) return { status: "not_found" };
  return { status: "valid", kind: doc.type, certificate, issuedOn: issuedOnDate(doc.generatedAt, profile.timezone), issuer: profile.name };
}

/** Test helper. */
export function clearVerifyCacheForTests(): void {
  cache.clear();
}
