import { createElement } from "react";
import { audit } from "@/lib/audit";
import { prisma, type Tx } from "@/lib/db";
import { isUniqueViolationOf } from "@/lib/db-errors";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "@/lib/errors";
import { todayInTimeZone } from "@/lib/format";
import { renderPdf } from "@/lib/pdf/render";
import { verifyAddress } from "@/lib/public-url";
import { authorizeExport, authorize, hasPermission, scopeFor, type AuthContext } from "@/lib/rbac/authorize";
import { toCsv } from "@/lib/csv";
import { ensureSequenceAtLeast, formatSequence, nextSequence, sequenceKey, type FormatTokens } from "@/lib/sequence";
import {
  discardIssuedDocument,
  issuedDocumentStateTx,
  loadBranding,
  prepareIssuedDocument,
  recordIssuedDocumentTx,
  revokeIssuedDocumentTx,
  type IssueDocumentInput,
} from "@/modules/documents/documents.service";
import { CertificateDocument } from "@/modules/documents/templates/certificate";
import { studentFeeDuesTx } from "@/modules/fees/ledger-reads.tx";
import { readStoredFile } from "@/modules/files/files.service";
import { openLoansOfStudentTx } from "@/modules/library/desk.service";
import { longestSessionNameTx, readCertificateSettingsTx, writeCertificateSettingsTx, type CertificateSettings } from "@/modules/settings/settings.service";
import { certificateSubjectTx, currentEnrollment, lockStudentShared, searchStudentsAnySession, studentLabels } from "@/modules/students/enrollment-reads.tx";
import { liveAllocationOfTx } from "@/modules/transport/transport.tx";
import {
  activeOnlyProblem,
  allowedActions,
  CERT_FIELDS_SCHEMA,
  CERT_FORMAT_KEY,
  CERT_SEQUENCE_BASE,
  CERT_TYPE_LABEL,
  certificateFormatProblem,
  clearanceProblem,
  CERTIFICATE_TYPES,
  makerCheckerProblem,
  type CertificateAction,
  type CertificateSnapshot,
  type CertificateTypeName,
  type Clearance,
} from "./certificate-rules";
import { assertCanIssue, assertCanPrepare, canIssueCertificates, canPrepareCertificates } from "./certificates.policy";

/**
 * Phase 7C certificates (PHASE_7_PLAN §2.3, §2.7; O20–O26; ADR-050 / ADR-051). Issue is two transactions around the
 * render: (1) certificate FOR UPDATE → student FOR SHARE → clearance reads → settings FOR SHARE → serial LAST (gap-free);
 * the row becomes ISSUING with its serial and frozen snapshot. (2) after rendering outside any transaction: certificate
 * FOR UPDATE (still ISSUING, same version) → recordIssuedDocumentTx → ISSUED. A failure between them leaves ISSUING;
 * "finish issuing" renders again with a fresh verification code and the SAME serial. The code is printed on the PDF
 * only — never returned, stored, logged or audited.
 */
const actorOf = (ctx: AuthContext) => ({ userId: ctx.userId, label: ctx.username, ipHash: ctx.ipHash, requestId: ctx.requestId });
const LIVE_TC = { index: "certificate_live_tc_key", fields: ["studentId"] };
const ORIGINAL_SERIAL = { index: "certificate_original_serial_key", fields: ["type", "serialNo"] };
const PAGE_SIZE = 25;

const CERT_SELECT = {
  id: true,
  type: true,
  copyKind: true,
  duplicateOfId: true,
  studentId: true,
  academicSessionId: true,
  serialNo: true,
  status: true,
  fields: true,
  snapshot: true,
  documentId: true,
  preparedById: true,
  preparedAt: true,
  issuedById: true,
  issuedAt: true,
  cancelledAt: true,
  cancelReason: true,
  clearanceAck: true,
  printCount: true,
  version: true,
} as const;

async function lockTimeout(tx: Tx) {
  await tx.$queryRaw`SELECT set_config('lock_timeout', '5s', true) AS lock_timeout`;
}

async function lockCertificateTx(tx: Tx, id: string, version?: number) {
  const locked = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM certificate WHERE id = ${id} AND deleted_at IS NULL FOR UPDATE`;
  if (!locked[0]) throw new NotFoundError("Certificate not found.");
  const c = await tx.certificate.findUniqueOrThrow({ where: { id }, select: CERT_SELECT });
  if (version !== undefined && c.version !== version) throw new ConflictError("This certificate was changed by someone else. Reload and try again.");
  return c;
}

/** Entered values → the type's whitelisted shape (form keys `f.<key>` arrive without the prefix). */
function parseFields(type: CertificateTypeName, raw: Record<string, unknown>) {
  const r = CERT_FIELDS_SCHEMA[type].safeParse(raw);
  if (!r.success) {
    const details = r.error.issues.map((i) => ({ path: `f.${i.path.join(".")}`, message: i.message }));
    throw new ValidationError(details[0]?.message ?? "Check the certificate details.", details);
  }
  return r.data as Record<string, string | number | null>;
}

const asRecord = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

/** O22 clearance facts (reads only; Prisma queues them on one transaction). The amount only for fee.read holders at ALL. */
async function clearanceTx(db: Tx | typeof prisma, ctx: AuthContext, studentId: string, today: string): Promise<Clearance> {
  const dues = await studentFeeDuesTx(db, studentId, today);
  const lib = await openLoansOfStudentTx(db, studentId);
  const transport = await liveAllocationOfTx(db, studentId);
  return { feesOutstanding: hasPermission(ctx, "fee.read") && scopeFor(ctx, "fee.read") === "ALL" ? dues.amount : null, hasFeeDues: dues.hasDues, openLoans: lib.openLoans, libraryFinesDue: lib.openFines, liveTransport: transport };
}

function tokensFor(settings: CertificateSettings, issuedOn: string): FormatTokens {
  return { code: settings.shortCode ?? undefined, year: Number(issuedOn.slice(0, 4)), session: settings.currentSessionName ?? undefined };
}

function formatGap(format: string, settings: CertificateSettings): string | null {
  if (format.includes("{CODE}") && !settings.shortCode) return "The certificate number uses {CODE}, but the school's short code isn't set.";
  if (format.includes("{SESSION}") && !settings.currentSessionName) return "The certificate number uses {SESSION}, but no current academic session is set.";
  return null;
}

// ───────────────────────────── Reads ─────────────────────────────

export async function searchStudentsForCertificate(ctx: AuthContext, q: string) {
  assertCanPrepare(ctx);
  const rows = await searchStudentsAnySession(prisma, q);
  return rows.map((r) => ({ studentId: r.studentId, studentCode: r.studentCode, admissionNo: r.admissionNo, fullName: r.fullName, className: r.className, sectionCode: r.sectionCode, enrollmentStatus: r.status }));
}

/** Student matches per name search (searchStudentsAnySession's cap): an export with this many refuses, never truncates. */
const STUDENT_SEARCH_CAP = 20;

async function registerWhere(filter: { type: "" | CertificateTypeName; status: string; q: string }, forExport = false) {
  let studentIds: string[] | undefined;
  const q = filter.q.trim();
  const serialMatch = q.length > 0 ? q.toUpperCase() : null;
  if (q.length >= 2) studentIds = (await searchStudentsAnySession(prisma, q)).map((s) => s.studentId);
  // Review 7F-M4 L4: the search stops at 20 students; a CSV must then refuse rather than silently miss certificates.
  if (forExport && studentIds && studentIds.length >= STUDENT_SEARCH_CAP) throw new ConflictError("The search matches too many students for an export. Make it more specific (or clear it to export everything).");
  return {
    deletedAt: null,
    ...(filter.type ? { type: filter.type } : {}),
    ...(filter.status ? { status: filter.status as "DRAFT" | "ISSUING" | "ISSUED" | "CANCELLED" } : {}),
    ...(serialMatch ? { OR: [{ serialNo: serialMatch }, ...(studentIds && studentIds.length ? [{ studentId: { in: studentIds } }] : [])] } : {}),
  };
}

export async function listCertificates(ctx: AuthContext, filter: { type: "" | CertificateTypeName; status: string; q: string; page: number }) {
  assertCanPrepare(ctx);
  const where = await registerWhere(filter);
  const [total, rows] = await Promise.all([
    prisma.certificate.count({ where }),
    prisma.certificate.findMany({
      where,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      skip: (filter.page - 1) * PAGE_SIZE,
      take: PAGE_SIZE,
      select: { id: true, type: true, copyKind: true, serialNo: true, status: true, studentId: true, preparedAt: true, issuedAt: true, printCount: true },
    }),
  ]);
  const labels = await studentLabels(prisma, [...new Set(rows.map((r) => r.studentId))]);
  return {
    total,
    page: filter.page,
    pageSize: PAGE_SIZE,
    rows: rows.map((r) => ({ ...r, studentCode: labels.get(r.studentId)?.studentCode ?? "-", fullName: labels.get(r.studentId)?.fullName ?? "-" })),
  };
}

export const CERTIFICATE_EXPORT_MAX_ROWS = 5000;

/**
 * Phase 7F-M4 — the certificate register as CSV: `export.run` + a certificate permission at ALL (never portal).
 * Column whitelist: serial, type, copy, status, student ID and name, prepared / issued dates, print count — no date of
 * birth, parentage, fields or verification code. > 5,000 rows refused (never truncated); formula-safe; audited with the
 * filters and row count only.
 */
export async function exportCertificateRegister(ctx: AuthContext, filter: { type: "" | CertificateTypeName; status: string; q: string }): Promise<{ csv: string; rows: number; fileName: string }> {
  authorizeExport(ctx);
  assertCanPrepare(ctx);
  const where = await registerWhere(filter, true);
  const rows = await prisma.certificate.findMany({
    where,
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    take: CERTIFICATE_EXPORT_MAX_ROWS + 1,
    select: { type: true, copyKind: true, serialNo: true, status: true, studentId: true, preparedAt: true, issuedAt: true, printCount: true },
  });
  if (rows.length > CERTIFICATE_EXPORT_MAX_ROWS) throw new ConflictError(`The register has more than ${CERTIFICATE_EXPORT_MAX_ROWS} rows for these filters; narrow them and try again.`);
  const labels = await studentLabels(prisma, [...new Set(rows.map((r) => r.studentId))]);
  const day = (x: Date | null) => (x ? x.toISOString().slice(0, 10) : "");
  const csv = toCsv(
    ["Serial", "Type", "Copy", "Status", "Student ID", "Student", "Prepared on", "Issued on", "Prints"],
    rows.map((r) => [r.serialNo ?? "", CERT_TYPE_LABEL[r.type], r.copyKind === "DUPLICATE" ? "Duplicate" : "Original", r.status, labels.get(r.studentId)?.studentCode ?? "", labels.get(r.studentId)?.fullName ?? "", day(r.preparedAt), day(r.issuedAt), r.printCount]),
  );
  await prisma.$transaction((tx) => audit(tx, actorOf(ctx), { action: "certificate.register_export", entityType: "Certificate", entityId: "register", after: { filters: { type: filter.type, status: filter.status, search: filter.q !== "" }, rows: rows.length, format: "csv" } }));
  return { csv, rows: rows.length, fileName: `certificates-${new Date().toISOString().slice(0, 10)}.csv` };
}

export async function getCertificate(ctx: AuthContext, id: string) {
  assertCanPrepare(ctx);
  const c = await prisma.certificate.findFirst({ where: { id, deletedAt: null }, select: CERT_SELECT });
  if (!c) throw new NotFoundError("Certificate not found.");
  const subject = await certificateSubjectTx(prisma, c.studentId, c.academicSessionId);
  if (!subject) throw new NotFoundError("Certificate not found.");
  const issuer = canIssueCertificates(ctx);
  const ISSUER_ACTIONS: CertificateAction[] = ["issue", "finish", "cancel", "duplicate", "download"];
  const actions = allowedActions(c.status, c.copyKind).filter((a) => (ISSUER_ACTIONS.includes(a) ? issuer : canPrepareCertificates(ctx)));
  const settings = await readCertificateSettingsTx(prisma);
  let clearance: Clearance | null = null;
  if (c.type === "TRANSFER" && c.status === "DRAFT" && issuer) clearance = await clearanceTx(prisma, ctx, c.studentId, todayInTimeZone(settings.timezone ?? undefined));
  const makerChecker = c.status === "DRAFT" || c.status === "ISSUING" ? makerCheckerProblem(c.type, c.preparedById, ctx.userId) : null;
  const doc = c.documentId ? await issuedDocumentStateTx(prisma, c.documentId) : null;
  const visibleActions = doc?.revoked ? actions.filter((a) => a !== "download" && a !== "duplicate") : actions;
  return {
    id: c.id,
    type: c.type,
    copyKind: c.copyKind,
    duplicateOfId: c.duplicateOfId,
    serialNo: c.serialNo,
    status: c.status,
    fields: asRecord(c.fields),
    preparedAt: c.preparedAt,
    issuedAt: c.issuedAt,
    cancelledAt: c.cancelledAt,
    cancelReason: c.cancelReason,
    printCount: c.printCount,
    version: c.version,
    preparedByMe: c.preparedById === ctx.userId,
    documentRevoked: doc?.revoked ?? false,
    clearanceAck: c.clearanceAck,
    student: { studentCode: subject.studentCode, admissionNo: subject.admissionNo, fullName: subject.fullName, className: subject.className, sectionCode: subject.sectionCode, sessionName: subject.sessionName, studentStatus: subject.studentStatus },
    actions: visibleActions,
    makerChecker,
    clearance,
    requiresClearance: settings.tcRequiresClearance,
    formatSet: settings.formats[CERT_FORMAT_KEY[c.type]] !== null,
  };
}

// ───────────────────────────── Drafts ─────────────────────────────

export async function prepareCertificate(ctx: AuthContext, input: { studentId: string; type: CertificateTypeName; fields: Record<string, string> }) {
  assertCanPrepare(ctx);
  const fields = parseFields(input.type, input.fields);
  const enrollment = await currentEnrollment(prisma, input.studentId);
  if (!enrollment) throw new NotFoundError("Student not found.");
  const subject = await certificateSubjectTx(prisma, input.studentId, enrollment.academicSessionId);
  if (!subject) throw new NotFoundError("Student not found.");
  const problem = activeOnlyProblem(input.type, subject.studentStatus);
  if (problem) throw new ValidationError(problem);
  try {
    return await prisma.$transaction(async (tx) => {
      await lockTimeout(tx);
      if (!(await lockStudentShared(tx, input.studentId))) throw new NotFoundError("Student not found.");
      if (input.type === "TRANSFER") {
        const live = await tx.certificate.findFirst({ where: { studentId: input.studentId, type: "TRANSFER", copyKind: "ORIGINAL", status: { not: "CANCELLED" }, deletedAt: null }, select: { serialNo: true } });
        if (live) throw liveTcConflict(live.serialNo);
      }
      const c = await tx.certificate.create({
        data: { type: input.type, studentId: input.studentId, academicSessionId: enrollment.academicSessionId, fields, preparedById: ctx.userId },
        select: { id: true },
      });
      await audit(tx, actorOf(ctx), { action: "certificate.prepare", entityType: "Certificate", entityId: c.id, after: { type: input.type, studentId: input.studentId, academicSessionId: enrollment.academicSessionId } });
      return { id: c.id };
    });
  } catch (e) {
    if (isUniqueViolationOf(e, LIVE_TC)) throw liveTcConflict(null);
    throw e;
  }
}

function liveTcConflict(serialNo: string | null) {
  return new ConflictError(
    serialNo
      ? `This student already has transfer certificate ${serialNo}. Cancel it (or issue a duplicate) instead of preparing another.`
      : "This student already has a transfer certificate in progress. Open it from the register.",
  );
}

/** Edits a draft. The editor becomes its preparer, so whoever shaped a TC's content can't also issue it (O20). */
export async function updateCertificateDraft(ctx: AuthContext, input: { id: string; version: number; fields: Record<string, string> }) {
  assertCanPrepare(ctx);
  await prisma.$transaction(async (tx) => {
    await lockTimeout(tx);
    const c = await lockCertificateTx(tx, input.id, input.version);
    if (c.status !== "DRAFT") throw new ConflictError("Only a draft can be edited.");
    const fields = parseFields(c.type, input.fields);
    await tx.certificate.update({ where: { id: c.id }, data: { fields, preparedById: ctx.userId, preparedAt: new Date(), version: { increment: 1 } }, select: { id: true } });
    await audit(tx, actorOf(ctx), { action: "certificate.update", entityType: "Certificate", entityId: c.id, before: { preparedById: c.preparedById }, after: { preparedById: ctx.userId } });
  });
}

/** A draft has no number and no document: discarding deletes it (the only hard delete). */
export async function discardCertificateDraft(ctx: AuthContext, input: { id: string; version: number }) {
  assertCanPrepare(ctx);
  await prisma.$transaction(async (tx) => {
    await lockTimeout(tx);
    const c = await lockCertificateTx(tx, input.id, input.version);
    if (c.status !== "DRAFT") throw new ConflictError("Only a draft can be discarded.");
    await tx.certificate.delete({ where: { id: c.id } });
    await audit(tx, actorOf(ctx), { action: "certificate.discard", entityType: "Certificate", entityId: c.id, before: { type: c.type, studentId: c.studentId } });
  });
}

// ───────────────────────────── Issue (two transactions around the render) ─────────────────────────────

export async function issueCertificate(ctx: AuthContext, input: { id: string; version: number; clearanceAck: boolean }) {
  assertCanIssue(ctx);
  let reserved: { id: string; serialNo: string; snapshot: CertificateSnapshot; version: number };
  try {
    reserved = await prisma.$transaction(async (tx) => {
      await lockTimeout(tx);
      const c = await lockCertificateTx(tx, input.id, input.version);
      if (c.status !== "DRAFT" || c.copyKind !== "ORIGINAL") throw new ConflictError("Only a draft can be issued.");
      const mc = makerCheckerProblem(c.type, c.preparedById, ctx.userId);
      if (mc) throw new ForbiddenError(mc);
      if (!(await lockStudentShared(tx, c.studentId))) throw new NotFoundError("Student not found.");
      const subject = await certificateSubjectTx(tx, c.studentId, c.academicSessionId);
      if (!subject) throw new NotFoundError("Student not found.");
      const status = activeOnlyProblem(c.type, subject.studentStatus);
      if (status) throw new ValidationError(status);
      const settings0 = await readCertificateSettingsTx(tx);
      const issuedOn = todayInTimeZone(settings0.timezone ?? undefined);
      let clearanceAck: boolean | null = null;
      let clearanceSummary: Record<string, unknown> | null = null;
      let clearance: Clearance | null = null;
      if (c.type === "TRANSFER") {
        clearance = await clearanceTx(tx, ctx, c.studentId, issuedOn);
        const problem = clearanceProblem(clearance, { requiresClearance: settings0.tcRequiresClearance, acknowledged: input.clearanceAck });
        if (problem) throw new ValidationError(problem, [{ path: "clearanceAck", message: problem }]);
        clearanceAck = input.clearanceAck;
        // Facts, never the amount (the audit log is read more widely than fee.read).
        clearanceSummary = { hasFeeDues: clearance.hasFeeDues, openLoans: clearance.openLoans, libraryFinesDue: clearance.libraryFinesDue, liveTransport: clearance.liveTransport };
      }
      const fields = parseFields(c.type, asRecord(c.fields));
      // Lock order §2.7: settings FOR SHARE (the format), then the sequence LAST.
      const settings = await readCertificateSettingsTx(tx, "share");
      // Review 7C L1: the clearance rule may have changed before the share lock — re-check under it.
      if (clearance) {
        const again = clearanceProblem(clearance, { requiresClearance: settings.tcRequiresClearance, acknowledged: input.clearanceAck });
        if (again) throw new ValidationError(again, [{ path: "clearanceAck", message: again }]);
      }
      const format = settings.formats[CERT_FORMAT_KEY[c.type]];
      if (!format) throw new ValidationError(`Set the ${CERT_TYPE_LABEL[c.type].toLowerCase()} number format first (Certificates → Numbering).`);
      const gap = formatGap(format, settings);
      if (gap) throw new ValidationError(gap);
      const tokens = tokensFor(settings, issuedOn);
      const seq = await nextSequence(tx, sequenceKey(CERT_SEQUENCE_BASE[c.type], format, tokens));
      const serialNo = formatSequence(format, seq, tokens);
      const snapshot: CertificateSnapshot = {
        v: 1,
        type: c.type,
        serialNo,
        issuedOn,
        student: {
          name: subject.fullName,
          studentCode: subject.studentCode,
          admissionNo: subject.admissionNo,
          dob: subject.dob,
          gender: subject.gender,
          admissionDate: subject.admissionDate,
          fatherName: subject.fatherName,
          motherName: subject.motherName,
          guardianName: subject.guardianName,
          className: subject.className,
          sectionCode: subject.sectionCode,
          sessionName: subject.sessionName,
          leftOn: subject.leftOn,
        },
        fields,
      };
      const updated = await tx.certificate.update({
        where: { id: c.id },
        data: { status: "ISSUING", serialNo, snapshot: snapshot as object, issuedById: ctx.userId, clearanceAck, version: { increment: 1 } },
        select: { version: true },
      });
      await audit(tx, actorOf(ctx), { action: "certificate.issue_start", entityType: "Certificate", entityId: c.id, after: { type: c.type, serialNo, studentId: c.studentId, clearanceAck, clearance: clearanceSummary } });
      return { id: c.id, serialNo, snapshot, version: updated.version };
    });
  } catch (e) {
    if (isUniqueViolationOf(e, ORIGINAL_SERIAL)) throw new ConflictError("That certificate number is already used (the number format was changed to repeat old numbers). Change the format or the starting number.");
    throw e;
  }
  return completeIssue(ctx, reserved.id, reserved.snapshot, reserved.version, false);
}

/** ISSUING → render again (fresh verification code, the SAME serial) → ISSUED. */
export async function finishIssuingCertificate(ctx: AuthContext, input: { id: string; version: number }) {
  assertCanIssue(ctx);
  const c = await prisma.certificate.findFirst({ where: { id: input.id, deletedAt: null }, select: CERT_SELECT });
  if (!c) throw new NotFoundError("Certificate not found.");
  if (c.status !== "ISSUING") throw new ConflictError("This certificate isn't waiting to be finished.");
  if (c.version !== input.version) throw new ConflictError("This certificate was changed by someone else. Reload and try again.");
  if (c.copyKind === "ORIGINAL") {
    const mc = makerCheckerProblem(c.type, c.preparedById, ctx.userId);
    if (mc) throw new ForbiddenError(mc);
  }
  return completeIssue(ctx, c.id, c.snapshot as unknown as CertificateSnapshot, c.version, c.copyKind === "DUPLICATE");
}

async function completeIssue(ctx: AuthContext, id: string, snapshot: CertificateSnapshot, version: number, duplicate: boolean) {
  const docInput: IssueDocumentInput = { type: "CERTIFICATE", subject: { type: "Certificate", id }, fileName: `${snapshot.serialNo}${duplicate ? "-duplicate" : ""}.pdf`, purpose: "certificate.pdf" };
  let prepared: Awaited<ReturnType<typeof prepareIssuedDocument>>;
  try {
    const branding = await loadBranding();
    prepared = await prepareIssuedDocument(ctx, docInput, async (code) =>
      renderPdf(createElement(CertificateDocument, { branding, snapshot, verificationCode: code, verifyAt: verifyAddress(), duplicate, generatedAt: new Date() })),
    );
  } catch (e) {
    console.error("[certificates] render failed", e instanceof Error ? e.name : "unknown");
    throw new ConflictError(`Number ${snapshot.serialNo} is reserved, but the PDF could not be made. Open the certificate and use "Finish issuing" to try again.`);
  }
  try {
    await prisma.$transaction(async (tx) => {
      await lockTimeout(tx);
      const c = await lockCertificateTx(tx, id);
      if (c.status !== "ISSUING" || c.version !== version) throw new ConflictError("Someone else finished this certificate. Reload to see it.");
      // Review 7C L3: whoever completes is recorded as the issuer, so the DB maker-checker CHECK covers finishing too.
      if (c.copyKind === "ORIGINAL") {
        const mc = makerCheckerProblem(c.type, c.preparedById, ctx.userId);
        if (mc) throw new ForbiddenError(mc);
      }
      const doc = await recordIssuedDocumentTx(tx, ctx, prepared, docInput);
      await tx.certificate.update({ where: { id }, data: { status: "ISSUED", documentId: doc.id, issuedAt: new Date(), issuedById: ctx.userId, version: { increment: 1 } }, select: { id: true } });
      if (c.duplicateOfId) {
        const original = await tx.certificate.findUniqueOrThrow({ where: { id: c.duplicateOfId }, select: { documentId: true } });
        if (original.documentId) await revokeIssuedDocumentTx(tx, ctx, original.documentId, `Duplicate issued (${snapshot.serialNo}).`);
      }
      await audit(tx, actorOf(ctx), { action: "certificate.issue", entityType: "Certificate", entityId: id, after: { serialNo: snapshot.serialNo, documentId: doc.id, duplicate } });
    });
  } catch (e) {
    await discardIssuedDocument(prepared);
    throw e;
  }
  return { id, serialNo: snapshot.serialNo };
}

// ───────────────────────────── Cancel / duplicate / download ─────────────────────────────

export async function cancelCertificate(ctx: AuthContext, input: { id: string; version: number; reason: string }) {
  assertCanIssue(ctx);
  await prisma.$transaction(async (tx) => {
    await lockTimeout(tx);
    const c = await lockCertificateTx(tx, input.id, input.version);
    if (c.status !== "ISSUED") throw new ConflictError("Only an issued certificate can be cancelled.");
    const liveDuplicate = await tx.certificate.count({ where: { duplicateOfId: c.id, status: { in: ["ISSUING", "ISSUED"] }, deletedAt: null } });
    if (liveDuplicate > 0) throw new ConflictError("A duplicate of this certificate is in use. Cancel the duplicate instead.");
    await tx.certificate.update({ where: { id: c.id }, data: { status: "CANCELLED", cancelledById: ctx.userId, cancelledAt: new Date(), cancelReason: input.reason, version: { increment: 1 } }, select: { id: true } });
    if (c.documentId) await revokeIssuedDocumentTx(tx, ctx, c.documentId, `Certificate cancelled: ${input.reason}`);
    await audit(tx, actorOf(ctx), { action: "certificate.cancel", entityType: "Certificate", entityId: c.id, after: { serialNo: c.serialNo, reason: input.reason } });
  });
}

/** O23: a new row with the SAME serial, stamped DUPLICATE; the copy it replaces stops verifying once the duplicate is stored. */
export async function duplicateCertificate(ctx: AuthContext, input: { id: string; version: number; reason: string }) {
  assertCanIssue(ctx);
  const created = await prisma.$transaction(async (tx) => {
    await lockTimeout(tx);
    const c = await lockCertificateTx(tx, input.id, input.version);
    if (c.status !== "ISSUED" || !c.documentId || !c.serialNo || !c.snapshot) throw new ConflictError("Only an issued certificate can be duplicated.");
    const doc = await issuedDocumentStateTx(tx, c.documentId);
    if (!doc || doc.revoked) throw new ConflictError("This copy has already been replaced. Duplicate the newest copy instead.");
    const pending = await tx.certificate.count({ where: { duplicateOfId: c.id, status: "ISSUING", deletedAt: null } });
    if (pending > 0) throw new ConflictError("A duplicate of this certificate is being issued. Finish it first.");
    const dup = await tx.certificate.create({
      data: {
        type: c.type,
        copyKind: "DUPLICATE",
        duplicateOfId: c.id,
        studentId: c.studentId,
        academicSessionId: c.academicSessionId,
        serialNo: c.serialNo,
        status: "ISSUING",
        fields: c.fields as object,
        snapshot: c.snapshot as object,
        preparedById: ctx.userId,
        issuedById: ctx.userId,
        clearanceAck: c.clearanceAck,
      },
      select: { id: true, version: true },
    });
    await audit(tx, actorOf(ctx), { action: "certificate.duplicate_start", entityType: "Certificate", entityId: dup.id, after: { of: c.id, serialNo: c.serialNo, reason: input.reason } });
    return { id: dup.id, version: dup.version, snapshot: c.snapshot as unknown as CertificateSnapshot };
  });
  return completeIssue(ctx, created.id, created.snapshot, created.version, true);
}

/** The stored PDF (issuers only — the file purpose certificate.pdf is read with certificate.issue). Counted and audited. */
export async function downloadCertificate(ctx: AuthContext, id: string) {
  assertCanIssue(ctx);
  const c = await prisma.certificate.findFirst({ where: { id, deletedAt: null }, select: { id: true, documentId: true, serialNo: true, copyKind: true } });
  if (!c?.documentId) throw new NotFoundError("Certificate not found.");
  const doc = await issuedDocumentStateTx(prisma, c.documentId);
  if (!doc?.fileId) throw new NotFoundError("Certificate not found.");
  // Review 7C L2: a cancelled or replaced copy would print as a clean certificate — never serve it.
  if (doc.revoked) throw new ConflictError("This copy was cancelled or replaced by a duplicate, so it can't be printed again.");
  const file = await readStoredFile(ctx, doc.fileId, { purpose: "certificate.pdf", owner: { type: "GeneratedDocument", id: c.documentId } });
  await prisma.$transaction(async (tx) => {
    await tx.certificate.update({ where: { id: c.id }, data: { printCount: { increment: 1 } }, select: { id: true } });
    await audit(tx, actorOf(ctx), { action: "certificate.download", entityType: "Certificate", entityId: c.id, after: { serialNo: c.serialNo } });
  });
  return { bytes: file.bytes, fileName: `${c.serialNo ?? "certificate"}${c.copyKind === "DUPLICATE" ? "-duplicate" : ""}.pdf` };
}

// ───────────────────────────── Numbering settings (O21) ─────────────────────────────

const canManageSettings = (ctx: AuthContext) => !ctx.portal && hasPermission(ctx, "settings.manage");

async function issuedCountsTx(db: Tx | typeof prisma): Promise<Record<CertificateTypeName, number>> {
  const groups = await db.certificate.groupBy({ by: ["type"], where: { serialNo: { not: null } }, _count: { _all: true } });
  const out = { BONAFIDE: 0, CHARACTER: 0, TRANSFER: 0 };
  for (const g of groups) out[g.type] = g._count._all;
  return out;
}

export async function getCertificateSettings(ctx: AuthContext) {
  if (!canPrepareCertificates(ctx) && !canManageSettings(ctx)) throw new ForbiddenError();
  const [settings, issued] = await Promise.all([readCertificateSettingsTx(prisma), issuedCountsTx(prisma)]);
  return {
    formats: settings.formats,
    tcRequiresClearance: settings.tcRequiresClearance,
    issued,
    shortCode: settings.shortCode,
    canManageSettings: canManageSettings(ctx),
    /** Formats: issuers before the type's first issue; settings.manage always (KI-104 rule). */
    canEditFormat: Object.fromEntries(CERTIFICATE_TYPES.map((t) => [t, canManageSettings(ctx) || (canIssueCertificates(ctx) && issued[t] === 0)])) as Record<CertificateTypeName, boolean>,
  };
}

export async function updateCertificateSettings(ctx: AuthContext, input: { certBonafide: string; certCharacter: string; certTransfer: string; tcRequiresClearance: boolean }) {
  if (!canIssueCertificates(ctx) && !canManageSettings(ctx)) throw new ForbiddenError();
  await prisma.$transaction(async (tx) => {
    await lockTimeout(tx);
    const cur = await readCertificateSettingsTx(tx, "update");
    const issued = await issuedCountsTx(tx);
    const longest = await longestSessionNameTx(tx);
    const next = { certBonafide: input.certBonafide || null, certCharacter: input.certCharacter || null, certTransfer: input.certTransfer || null };
    const issues: { path: string; message: string }[] = [];
    for (const t of CERTIFICATE_TYPES) {
      const key = CERT_FORMAT_KEY[t];
      if (next[key] === cur.formats[key]) continue;
      if (!canManageSettings(ctx) && issued[t] > 0) throw new ForbiddenError(`${CERT_TYPE_LABEL[t]}s already have numbers, so only the school administrator can change this format.`);
      // Review 7C L4: once a starting number was set, a format change could move to another counter and restart at 1.
      if (!canManageSettings(ctx) && (await startNumberSetTx(tx, t))) throw new ForbiddenError(`A starting number was set for ${CERT_TYPE_LABEL[t].toLowerCase()}s, so only the school administrator can change this format.`);
      const v = next[key];
      const problem = v === null ? null : certificateFormatProblem(v, { code: cur.shortCode, longestSession: longest });
      if (problem) issues.push({ path: key, message: problem });
    }
    if (issues.length) throw new ValidationError(issues[0].message, issues);
    if (input.tcRequiresClearance !== cur.tcRequiresClearance && !canManageSettings(ctx)) throw new ForbiddenError("Only the school administrator can change the TC clearance rule.");
    await writeCertificateSettingsTx(tx, ctx, { formats: next, tcRequiresClearance: input.tcRequiresClearance });
  });
}

/**
 * "Continue from the paper register" (O21): before a type's first issue, `settings.manage` may set the next number
 * (the counter can only move forward — ensureSequenceAtLeast). Applies to the series of today's year / current session
 * when the format resets on them. Audited.
 */
async function startNumberSetTx(tx: Tx, type: CertificateTypeName): Promise<boolean> {
  const base = CERT_SEQUENCE_BASE[type];
  const rows = await tx.$queryRaw<{ n: bigint }[]>`SELECT count(*) AS n FROM sequence_counter WHERE (key = ${`${base}:all`} OR key LIKE ${`${base}:%`}) AND value > 0`;
  return Number(rows[0]?.n ?? 0) > 0;
}

export async function setCertificateStartNumber(ctx: AuthContext, input: { type: CertificateTypeName; next: number }) {
  if (!canManageSettings(ctx)) throw new ForbiddenError();
  await prisma.$transaction(async (tx) => {
    await lockTimeout(tx);
    const settings = await readCertificateSettingsTx(tx, "update");
    const format = settings.formats[CERT_FORMAT_KEY[input.type]];
    if (!format) throw new ValidationError("Set the number format first.");
    const gap = formatGap(format, settings);
    if (gap) throw new ValidationError(gap);
    if ((await issuedCountsTx(tx))[input.type] > 0) throw new ConflictError(`${CERT_TYPE_LABEL[input.type]}s have already been issued; the numbering continues from the last one.`);
    const key = sequenceKey(CERT_SEQUENCE_BASE[input.type], format, tokensFor(settings, todayInTimeZone(settings.timezone ?? undefined)));
    await ensureSequenceAtLeast(tx, key, input.next - 1);
    await audit(tx, actorOf(ctx), { action: "certificate.start_number", entityType: "SequenceCounter", entityId: key, after: { type: input.type, next: input.next } });
  });
}
