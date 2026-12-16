import { describe, expect, it } from "vitest";
import { ForbiddenError } from "@/lib/errors";
import { buildPermissionMap, type AuthContext } from "@/lib/rbac/authorize";
import { normalizeGrant, ROLES } from "@/lib/rbac/catalog";
import { UPLOAD_RULES } from "@/lib/storage/upload-rules";
import { canIssueCertificates, canPrepareCertificates } from "@/modules/certificates/certificates.policy";
import {
  cancelCertificateSchema,
  certificateSettingsSchema,
  issueCertificateSchema,
  prepareCertificateSchema,
  startNumberSchema,
} from "@/modules/certificates/certificates.schemas";
import {
  cancelCertificate,
  discardCertificateDraft,
  downloadCertificate,
  duplicateCertificate,
  finishIssuingCertificate,
  getCertificate,
  getCertificateSettings,
  issueCertificate,
  listCertificates,
  prepareCertificate,
  searchStudentsForCertificate,
  setCertificateStartNumber,
  updateCertificateDraft,
  updateCertificateSettings,
} from "@/modules/certificates/certificates.service";

/** Phase 7C — certificate permission gates over every seeded role (refused before any database access) and inputs. */
function roleCtx(roleKey: string, extra: Partial<AuthContext> = {}): AuthContext {
  const role = ROLES.find((r) => r.key === roleKey)!;
  const rows = role.grants.map(normalizeGrant).map((g) => ({ roleKey, isSystem: !!role.isSystem, permissionKey: g.key, scope: g.scope }));
  return { userId: "u", username: "u", displayName: "U", roleKeys: [roleKey], sessionId: "s", isSuperAdmin: roleKey === "SUPER_ADMIN", permissions: buildPermissionMap(rows), ...extra };
}

const PREPARERS = ["SUPER_ADMIN", "SCHOOL_ADMIN", "PRINCIPAL", "VICE_PRINCIPAL", "ADMISSION_OFFICER"];
const ISSUERS = ["SUPER_ADMIN", "PRINCIPAL", "VICE_PRINCIPAL"];

describe("certificate roles (O20)", () => {
  it.each(ROLES.map((r) => r.key))("%s", (key) => {
    const c = roleCtx(key);
    expect(canPrepareCertificates(c)).toBe(PREPARERS.includes(key));
    expect(canIssueCertificates(c)).toBe(ISSUERS.includes(key));
  });

  it("a portal account never prepares or issues, whatever it holds", () => {
    const c = roleCtx("PRINCIPAL", { portal: { kind: "PARENT", guardianId: "g" } as unknown as AuthContext["portal"] });
    expect(canPrepareCertificates(c)).toBe(false);
    expect(canIssueCertificates(c)).toBe(false);
  });

  it("refuses non-preparers / non-issuers before touching the database", async () => {
    for (const key of ROLES.map((r) => r.key).filter((k) => !PREPARERS.includes(k))) {
      const c = roleCtx(key);
      await expect(searchStudentsForCertificate(c, "ab")).rejects.toBeInstanceOf(ForbiddenError);
      await expect(listCertificates(c, { type: "", status: "", q: "", page: 1 })).rejects.toBeInstanceOf(ForbiddenError);
      await expect(getCertificate(c, "x")).rejects.toBeInstanceOf(ForbiddenError);
      await expect(prepareCertificate(c, { studentId: "s", type: "BONAFIDE", fields: { purpose: "Bank" } })).rejects.toBeInstanceOf(ForbiddenError);
      await expect(updateCertificateDraft(c, { id: "x", version: 1, fields: {} })).rejects.toBeInstanceOf(ForbiddenError);
      await expect(discardCertificateDraft(c, { id: "x", version: 1 })).rejects.toBeInstanceOf(ForbiddenError);
    }
    for (const key of ROLES.map((r) => r.key).filter((k) => !ISSUERS.includes(k))) {
      const c = roleCtx(key);
      await expect(issueCertificate(c, { id: "x", version: 1, clearanceAck: false })).rejects.toBeInstanceOf(ForbiddenError);
      await expect(finishIssuingCertificate(c, { id: "x", version: 1 })).rejects.toBeInstanceOf(ForbiddenError);
      await expect(cancelCertificate(c, { id: "x", version: 1, reason: "Wrong" })).rejects.toBeInstanceOf(ForbiddenError);
      await expect(duplicateCertificate(c, { id: "x", version: 1, reason: "Lost" })).rejects.toBeInstanceOf(ForbiddenError);
      await expect(downloadCertificate(c, "x")).rejects.toBeInstanceOf(ForbiddenError);
    }
  });

  it("numbering: only issuers and settings managers; the start number and the clearance rule need settings.manage", async () => {
    for (const key of ["TEACHER", "ACCOUNTANT", "LIBRARIAN"].filter((k) => ROLES.some((r) => r.key === k))) {
      await expect(getCertificateSettings(roleCtx(key))).rejects.toBeInstanceOf(ForbiddenError);
      await expect(updateCertificateSettings(roleCtx(key), { certBonafide: "", certCharacter: "", certTransfer: "", tcRequiresClearance: false })).rejects.toBeInstanceOf(ForbiddenError);
    }
    await expect(setCertificateStartNumber(roleCtx("PRINCIPAL"), { type: "TRANSFER", next: 101 })).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("the stored PDF is a private certificate.pdf, uploaded and read only with certificate.issue", () => {
    expect(UPLOAD_RULES["certificate.pdf"]).toMatchObject({ visibility: "PRIVATE", uploadPermission: "certificate.issue", readPermission: "certificate.issue", ownerType: "GeneratedDocument", allowed: ["application/pdf"] });
  });
});

describe("certificate inputs (.strict)", () => {
  it("prepare / issue / cancel / settings / start number", () => {
    expect(prepareCertificateSchema.safeParse({ studentId: "s1", type: "TRANSFER", fields: { reasonForLeaving: "Moving" } }).success).toBe(true);
    expect(prepareCertificateSchema.safeParse({ studentId: "s1", type: "MIGRATION", fields: {} }).success).toBe(false);
    expect(prepareCertificateSchema.safeParse({ studentId: "s1", type: "BONAFIDE", fields: {}, serialNo: "X" }).success).toBe(false);
    expect(issueCertificateSchema.parse({ id: "c", version: "2", clearanceAck: "on" })).toEqual({ id: "c", version: 2, clearanceAck: true });
    expect(issueCertificateSchema.parse({ id: "c", version: "2" }).clearanceAck).toBe(false);
    expect(cancelCertificateSchema.safeParse({ id: "c", version: 1, reason: "x" }).success).toBe(false);
    expect(certificateSettingsSchema.parse({ certTransfer: " TC/{YYYY}/{SEQ:4} " })).toMatchObject({ certTransfer: "TC/{YYYY}/{SEQ:4}", certBonafide: "", tcRequiresClearance: false });
    expect(startNumberSchema.safeParse({ type: "TRANSFER", next: "1" }).success).toBe(false);
    expect(startNumberSchema.parse({ type: "TRANSFER", next: "1201" }).next).toBe(1201);
  });
});
