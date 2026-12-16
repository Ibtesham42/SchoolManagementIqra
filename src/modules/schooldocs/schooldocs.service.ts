import { randomUUID } from "node:crypto";
import type { Prisma } from "@/generated/prisma/client";
import { audit, type AuditActor } from "@/lib/audit";
import { prisma, type Tx } from "@/lib/db";
import { isTransactionBusy, isUniqueViolation } from "@/lib/db-errors";
import { ConflictError, NotFoundError, ServiceBusyError } from "@/lib/errors";
import { todayInTimeZone } from "@/lib/format";
import { stripDocumentImageMetadata } from "@/lib/images/photo";
import type { AuthContext } from "@/lib/rbac/authorize";
import { detectFileType } from "@/lib/storage/file-types";
import { discardUpload, prepareUpload, readStoredFile, recordUpload, retireStoredFile, type PreparedUpload } from "@/modules/files/files.service";
import { getSchoolTimezone } from "@/modules/settings/settings.public";
import { assertSchoolDocsManage, assertSchoolDocsRead, canManageSchoolDocs, seesConfidential } from "./schooldocs.policy";
import type { SchoolDocumentFields } from "./schooldocs.schemas";

/**
 * Phase 7E-M2 — institutional records register (O27, ADR-057). Same upload design as vehicle documents (KI-048):
 * pre-checks and the encrypted blob OUTSIDE the transaction, then ONE short transaction (the replaced row FOR UPDATE →
 * SUPERSEDED, StoredFile + SchoolDocument + audit); any failure discards the blob.
 * - Confidential rows exist only for `schooldoc.manage` holders: everyone else gets NotFound (list, detail, file).
 * - A version is superseded at most once (unique supersedes_id). Archive ends a CURRENT document without a successor.
 * - Remove = a mistaken upload: soft delete + file retired; the version it replaced becomes CURRENT again.
 * Audit carries ids, category, dates, the confidential flag, MIME type and size — never titles' reference numbers.
 */
const actorOf = (ctx: AuthContext): AuditActor => ({ userId: ctx.userId, label: ctx.username, ipHash: ctx.ipHash, requestId: ctx.requestId });
export const SCHOOL_DOCUMENT_OWNER_TYPE = "SchoolDocument";
const PURPOSE = "school.document" as const;
const PAGE = 25;
const d = (s: string | null) => (s === null ? null : new Date(`${s}T00:00:00.000Z`));
const iso = (x: Date | null) => (x ? x.toISOString().slice(0, 10) : null);
const plusDays = (day: string, n: number) => new Date(new Date(`${day}T00:00:00.000Z`).getTime() + n * 86_400_000).toISOString().slice(0, 10);

const busy = (e: unknown): never => {
  if (isTransactionBusy(e)) throw new ServiceBusyError();
  throw e;
};

/** The visibility filter for this reader (confidential rows only with manage). */
const visible = (ctx: AuthContext): Prisma.SchoolDocumentWhereInput => ({ deletedAt: null, ...(seesConfidential(ctx) ? {} : { confidential: false }) });

async function lockDocTx(tx: Tx, id: string) {
  const r = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM school_document WHERE id = ${id} AND deleted_at IS NULL FOR UPDATE`;
  if (!r[0]) throw new NotFoundError("Document not found.");
  return tx.schoolDocument.findUniqueOrThrow({ where: { id }, select: { id: true, status: true, version: true, category: true, fileId: true, supersedesId: true, confidential: true } });
}

export async function addSchoolDocument(ctx: AuthContext, fields: SchoolDocumentFields, file: { bytes: Uint8Array; fileName: string }) {
  assertSchoolDocsManage(ctx);
  if (fields.supersedesId && !(await prisma.schoolDocument.count({ where: { id: fields.supersedesId, deletedAt: null } }))) throw new NotFoundError("Document not found.");

  let bytes = file.bytes;
  const detected = detectFileType(bytes);
  if (detected === "image/jpeg" || detected === "image/png") bytes = await stripDocumentImageMetadata(bytes, detected);

  const documentId = randomUUID().replace(/-/g, "");
  const prepared: PreparedUpload = await prepareUpload(ctx, PURPOSE, bytes, file.fileName, { type: SCHOOL_DOCUMENT_OWNER_TYPE, id: documentId });
  try {
    return await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT set_config('lock_timeout', '5s', true) AS lock_timeout`;
      if (fields.supersedesId) {
        const old = await lockDocTx(tx, fields.supersedesId);
        if (old.status !== "CURRENT") throw new ConflictError("That document was already replaced or archived.");
        await tx.schoolDocument.update({ where: { id: old.id }, data: { status: "SUPERSEDED", version: { increment: 1 } } });
      }
      const stored = await recordUpload(tx, ctx, prepared);
      await tx.schoolDocument.create({
        data: {
          id: documentId,
          category: fields.category,
          label: fields.label,
          title: fields.title,
          referenceNo: fields.referenceNo,
          authority: fields.authority,
          issuedOn: d(fields.issuedOn),
          validFrom: d(fields.validFrom),
          expiresOn: d(fields.expiresOn),
          confidential: fields.confidential,
          fileId: stored.id,
          supersedesId: fields.supersedesId,
        },
      });
      await audit(tx, actorOf(ctx), {
        action: fields.supersedesId ? "schooldoc.supersede" : "schooldoc.upload",
        entityType: "SchoolDocument",
        entityId: documentId,
        after: { category: fields.category, issuedOn: fields.issuedOn, expiresOn: fields.expiresOn, confidential: fields.confidential, mimeType: prepared.mimeType, sizeBytes: prepared.sizeBytes, ...(fields.supersedesId ? { supersededDocumentId: fields.supersedesId } : {}) },
      });
      return { id: documentId };
    });
  } catch (e) {
    await discardUpload(prepared); // storage and database stay consistent
    if (isUniqueViolation(e, "supersedesId")) throw new ConflictError("That document was already replaced.");
    return busy(e);
  }
}

export async function archiveSchoolDocument(ctx: AuthContext, input: { id: string; version: number }) {
  assertSchoolDocsManage(ctx);
  try {
    await prisma.$transaction(async (tx) => {
      const doc = await lockDocTx(tx, input.id);
      if (doc.version !== input.version) throw new ConflictError("This document was changed by someone else. Reload and try again.");
      if (doc.status !== "CURRENT") throw new ConflictError("Only a current document can be archived.");
      await tx.schoolDocument.update({ where: { id: doc.id }, data: { status: "ARCHIVED", version: { increment: 1 } } });
      await audit(tx, actorOf(ctx), { action: "schooldoc.archive", entityType: "SchoolDocument", entityId: doc.id, before: { status: "CURRENT" }, after: { status: "ARCHIVED" } });
    });
  } catch (e) {
    busy(e);
  }
}

/** A mistaken upload: soft delete, file retired; the version it replaced (if still SUPERSEDED) becomes CURRENT again. */
export async function removeSchoolDocument(ctx: AuthContext, input: { id: string; version: number; reason: string }) {
  assertSchoolDocsManage(ctx);
  try {
    await prisma.$transaction(async (tx) => {
      const doc = await lockDocTx(tx, input.id);
      if (doc.version !== input.version) throw new ConflictError("This document was changed by someone else. Reload and try again.");
      if (doc.status === "SUPERSEDED") throw new ConflictError("A replaced version stays as history; remove the newer one first.");
      let restoredId: string | null = null;
      // Review 7E L2: only removing the CURRENT version brings the previous one back (an archived chain stays retired).
      if (doc.supersedesId && doc.status === "CURRENT") {
        const prev = await tx.$queryRaw<{ id: string; status: string }[]>`SELECT id, status::text AS status FROM school_document WHERE id = ${doc.supersedesId} AND deleted_at IS NULL FOR UPDATE`;
        if (prev[0]?.status === "SUPERSEDED") {
          await tx.schoolDocument.update({ where: { id: prev[0].id }, data: { status: "CURRENT", version: { increment: 1 } } });
          restoredId = prev[0].id;
        }
      }
      // supersedes_id is cleared so the restored version can be replaced again (unique).
      await tx.schoolDocument.update({ where: { id: doc.id }, data: { deletedAt: new Date(), supersedesId: null, version: { increment: 1 } } });
      await retireStoredFile(tx, ctx, doc.fileId);
      await audit(tx, actorOf(ctx), { action: "schooldoc.remove", entityType: "SchoolDocument", entityId: doc.id, before: { status: doc.status, category: doc.category }, after: { reason: input.reason, ...(restoredId ? { restoredDocumentId: restoredId } : {}) } });
    });
  } catch (e) {
    busy(e);
  }
}

// ───────────────────────────── Reads ─────────────────────────────

const LIST_SELECT = {
  id: true,
  category: true,
  label: true,
  title: true,
  referenceNo: true,
  authority: true,
  issuedOn: true,
  expiresOn: true,
  confidential: true,
  status: true,
} as const;

type ListRow = Prisma.SchoolDocumentGetPayload<{ select: typeof LIST_SELECT }>;
const shape = (r: ListRow, today: string) => ({
  id: r.id,
  category: r.category,
  label: r.label,
  title: r.title,
  referenceNo: r.referenceNo,
  authority: r.authority,
  issuedOn: iso(r.issuedOn),
  expiresOn: iso(r.expiresOn),
  confidential: r.confidential,
  status: r.status,
  expired: r.status === "CURRENT" && !!r.expiresOn && iso(r.expiresOn)! < today,
});

export async function listSchoolDocuments(ctx: AuthContext, filter: { q: string; category: string; status: "CURRENT" | "SUPERSEDED" | "ARCHIVED" | "ALL"; page: number }) {
  assertSchoolDocsRead(ctx);
  const q = filter.q.trim();
  const where: Prisma.SchoolDocumentWhereInput = {
    ...visible(ctx),
    ...(filter.status === "ALL" ? {} : { status: filter.status }),
    ...(filter.category ? { category: filter.category as ListRow["category"] } : {}),
    ...(q ? { OR: [{ title: { contains: q, mode: "insensitive" } }, { authority: { contains: q, mode: "insensitive" } }, { referenceNo: { equals: q } }] } : {}),
  };
  const today = todayInTimeZone(await getSchoolTimezone());
  const [total, rows] = await Promise.all([
    prisma.schoolDocument.count({ where }),
    prisma.schoolDocument.findMany({ where, orderBy: [{ category: "asc" }, { title: "asc" }, { id: "asc" }], skip: (filter.page - 1) * PAGE, take: PAGE, select: LIST_SELECT }),
  ]);
  return { total, page: filter.page, pageSize: PAGE, rows: rows.map((r) => shape(r, today)), canManage: canManageSchoolDocs(ctx) };
}

/** CURRENT documents expired or expiring within `withinDays` (default 60), soonest first. */
export async function listExpiringSchoolDocuments(ctx: AuthContext, withinDays = 60) {
  assertSchoolDocsRead(ctx);
  const today = todayInTimeZone(await getSchoolTimezone());
  const rows = await prisma.schoolDocument.findMany({
    where: { ...visible(ctx), status: "CURRENT", expiresOn: { not: null, lte: d(plusDays(today, withinDays))! } },
    orderBy: [{ expiresOn: "asc" }, { id: "asc" }],
    take: 200,
    select: LIST_SELECT,
  });
  return { today, rows: rows.map((r) => shape(r, today)) };
}

export async function getSchoolDocument(ctx: AuthContext, id: string) {
  assertSchoolDocsRead(ctx);
  const doc = await prisma.schoolDocument.findFirst({
    where: { id, ...visible(ctx) },
    select: { ...LIST_SELECT, validFrom: true, version: true, createdAt: true, supersedesId: true, file: { select: { mimeType: true, sizeBytes: true } } },
  });
  if (!doc) throw new NotFoundError("Document not found.");
  // The version chain, both ways, as far as this reader may see it (bounded).
  const history: { id: string; title: string; status: string; issuedOn: string | null; expiresOn: string | null }[] = [];
  let prevId = doc.supersedesId;
  for (let i = 0; prevId && i < 20; i++) {
    const p = await prisma.schoolDocument.findFirst({ where: { id: prevId, ...visible(ctx) }, select: { id: true, title: true, status: true, issuedOn: true, expiresOn: true, supersedesId: true } });
    if (!p) break;
    history.push({ id: p.id, title: p.title, status: p.status, issuedOn: iso(p.issuedOn), expiresOn: iso(p.expiresOn) });
    prevId = p.supersedesId;
  }
  const newer = await prisma.schoolDocument.findFirst({ where: { supersedesId: doc.id, ...visible(ctx) }, select: { id: true, title: true } });
  const today = todayInTimeZone(await getSchoolTimezone());
  const manage = canManageSchoolDocs(ctx);
  return {
    ...shape(doc, today),
    validFrom: iso(doc.validFrom),
    version: doc.version,
    createdAt: doc.createdAt,
    mimeType: doc.file.mimeType,
    sizeBytes: doc.file.sizeBytes,
    history,
    newer,
    canReplace: manage && doc.status === "CURRENT",
    canArchive: manage && doc.status === "CURRENT",
    canRemove: manage && doc.status !== "SUPERSEDED",
  };
}

/** Download: the reader's visibility first (confidential → manage), then the file layer's owner-bound purpose check. */
export async function readSchoolDocumentFile(ctx: AuthContext, id: string) {
  assertSchoolDocsRead(ctx);
  const doc = await prisma.schoolDocument.findFirst({ where: { id, ...visible(ctx) }, select: { id: true, fileId: true } });
  if (!doc) throw new NotFoundError("Document not found.");
  return readStoredFile(ctx, doc.fileId, { purpose: PURPOSE, owner: { type: SCHOOL_DOCUMENT_OWNER_TYPE, id: doc.id } });
}

/** For the daily alert (no user context): CURRENT, live documents expiring on or before `onOrBefore` (confidential included). */
export async function schoolDocExpiryCountTx(db: Tx | typeof prisma, onOrBefore: string): Promise<number> {
  return db.schoolDocument.count({ where: { deletedAt: null, status: "CURRENT", expiresOn: { not: null, lte: d(onOrBefore)! } } });
}
