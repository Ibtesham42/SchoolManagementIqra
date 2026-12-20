import { prisma } from "@/lib/db";
import type { CertificateCopyKind, CertificateType } from "@/generated/prisma/client";

/**
 * Phase 8A-M1 (ADR-052): the certificate facts a public verifier may see for a verified document — certificate type,
 * serial and whether it is a duplicate copy. Never the student, class, dates of birth or any snapshot field.
 *
 * Unauthenticated by design: the caller (verification service) has already matched an 80-bit verification code to
 * this document. Only ISSUED certificates answer (a cancelled one has its document revoked anyway).
 */
export type PublicCertificateFacts = { type: CertificateType; serialNo: string; duplicate: boolean };

export async function publicCertificateFacts(documentId: string): Promise<PublicCertificateFacts | null> {
  const c = await prisma.certificate.findUnique({ where: { documentId }, select: { type: true, serialNo: true, copyKind: true, status: true } });
  return toPublicCertificateFacts(c);
}

/** Pure: a certificate row → the public facts, or null unless it is ISSUED with a serial. */
export function toPublicCertificateFacts(c: { type: CertificateType; serialNo: string | null; copyKind: CertificateCopyKind; status: string } | null): PublicCertificateFacts | null {
  if (!c || c.status !== "ISSUED" || !c.serialNo) return null;
  return { type: c.type, serialNo: c.serialNo, duplicate: c.copyKind === "DUPLICATE" };
}
