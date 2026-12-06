import { randomUUID } from "node:crypto";
import { prisma } from "@/lib/db";
import { audit, type AuditActor } from "@/lib/audit";
import { isTransactionBusy } from "@/lib/db-errors";
import { NotFoundError, ServiceBusyError } from "@/lib/errors";
import { stripDocumentImageMetadata } from "@/lib/images/photo";
import type { AuthContext } from "@/lib/rbac/authorize";
import { detectFileType } from "@/lib/storage/file-types";
import { discardUpload, prepareUpload, readStoredFile, recordUpload, retireStoredFile, type PreparedUpload } from "@/modules/files/files.service";
import { assertTransportManage, assertTransportRead } from "./transport.policy";
import type { VehicleDocumentFields } from "./transport.schemas";
import { lockVehicleTx } from "./transport.tx";

/**
 * Phase 7A-M2 — vehicle documents (O7): RC, insurance, fitness, permit, PUC, road tax, other. Same design as staff
 * documents (KI-048): each StoredFile is PRIVATE, encrypted and owned by its VehicleDocument row; images are re-saved
 * without metadata (KI-068).
 *
 *   Upload: `transport.manage` (ALL) → vehicle pre-check → content detection / metadata strip → encrypted blob — all
 *   OUTSIDE the transaction → ONE short transaction: vehicle FOR UPDATE, supersede the current document of the same
 *   type (except OTHER — DB partial unique), StoredFile + VehicleDocument + audit → any failure discards the blob.
 *   Superseded documents stay readable as history (their files are NOT retired); removal (a mistaken upload) retires.
 *   Read: `transport.read` (ALL) here, then the file layer's owner-bound purpose check.
 * Audit entries carry ids, type, dates, MIME type and size — no document numbers (they may be policy numbers).
 */
const actorOf = (ctx: AuthContext): AuditActor => ({ userId: ctx.userId, label: ctx.username, ipHash: ctx.ipHash, requestId: ctx.requestId });
export const VEHICLE_DOCUMENT_OWNER_TYPE = "VehicleDocument";
const PURPOSE = "transport.vehicle_document" as const;
const newDocumentId = () => randomUUID().replace(/-/g, "");
const asDate = (d: string | null) => (d === null ? null : new Date(`${d}T00:00:00.000Z`));

const busy = (e: unknown): never => {
  if (isTransactionBusy(e)) throw new ServiceBusyError();
  throw e;
};

export async function addVehicleDocument(ctx: AuthContext, vehicleId: string, fields: VehicleDocumentFields, file: { bytes: Uint8Array; fileName: string }) {
  assertTransportManage(ctx);
  if (!(await prisma.transportVehicle.findFirst({ where: { id: vehicleId, deletedAt: null }, select: { id: true } }))) throw new NotFoundError("Vehicle not found.");

  let bytes = file.bytes;
  const detected = detectFileType(bytes);
  if (detected === "image/jpeg" || detected === "image/png") bytes = await stripDocumentImageMetadata(bytes, detected);

  const documentId = newDocumentId();
  const prepared: PreparedUpload = await prepareUpload(ctx, PURPOSE, bytes, file.fileName, { type: VEHICLE_DOCUMENT_OWNER_TYPE, id: documentId });
  try {
    return await prisma.$transaction(async (tx) => {
      await lockVehicleTx(tx, vehicleId);
      let supersededId: string | null = null;
      if (fields.type !== "OTHER") {
        const current = await tx.vehicleDocument.findFirst({ where: { vehicleId, type: fields.type, supersededAt: null, deletedAt: null }, select: { id: true } });
        if (current) {
          await tx.vehicleDocument.update({ where: { id: current.id }, data: { supersededAt: new Date(), version: { increment: 1 } } });
          supersededId = current.id;
        }
      }
      const stored = await recordUpload(tx, ctx, prepared);
      await tx.vehicleDocument.create({
        data: {
          id: documentId,
          vehicleId,
          type: fields.type,
          label: fields.label,
          number: fields.number,
          issuedOn: asDate(fields.issuedOn)!,
          expiresOn: asDate(fields.expiresOn),
          fileId: stored.id,
          createdById: ctx.userId,
        },
      });
      await audit(tx, actorOf(ctx), {
        action: supersededId ? "transport.vehicle_document.supersede" : "transport.vehicle_document.upload",
        entityType: "VehicleDocument",
        entityId: documentId,
        after: { vehicleId, type: fields.type, issuedOn: fields.issuedOn, expiresOn: fields.expiresOn, mimeType: prepared.mimeType, sizeBytes: prepared.sizeBytes, ...(supersededId ? { supersededDocumentId: supersededId } : {}) },
      });
      return { id: documentId, type: fields.type };
    });
  } catch (e) {
    await discardUpload(prepared); // storage and database stay consistent
    return busy(e);
  }
}

const DOC_SELECT = {
  id: true,
  type: true,
  label: true,
  number: true,
  issuedOn: true,
  expiresOn: true,
  supersededAt: true,
  createdAt: true,
  file: { select: { mimeType: true, sizeBytes: true } },
  createdBy: { select: { displayName: true } },
} as const;

/** Current documents first (by type), then up to 50 superseded ones (history), of one vehicle. */
export async function listVehicleDocuments(ctx: AuthContext, vehicleId: string) {
  assertTransportRead(ctx);
  const where = { vehicleId, deletedAt: null, vehicle: { deletedAt: null } };
  const [current, history] = await Promise.all([
    prisma.vehicleDocument.findMany({ where: { ...where, supersededAt: null }, orderBy: [{ type: "asc" }, { issuedOn: "desc" }], take: 50, select: DOC_SELECT }),
    prisma.vehicleDocument.findMany({ where: { ...where, supersededAt: { not: null } }, orderBy: [{ supersededAt: "desc" }], take: 50, select: DOC_SELECT }),
  ]);
  return { current, history };
}

export async function readVehicleDocument(ctx: AuthContext, vehicleId: string, documentId: string) {
  assertTransportRead(ctx);
  const doc = await prisma.vehicleDocument.findFirst({ where: { id: documentId, vehicleId, deletedAt: null, vehicle: { deletedAt: null } }, select: { id: true, fileId: true } });
  if (!doc) throw new NotFoundError("Document not found.");
  return readStoredFile(ctx, doc.fileId, { purpose: PURPOSE, owner: { type: VEHICLE_DOCUMENT_OWNER_TYPE, id: doc.id } });
}

/**
 * Removes a document uploaded by mistake (its file is retired; the S-15 job purges the blob after 30 days). If it was
 * the current one, the most recently superseded document of the same type becomes current again.
 */
export async function removeVehicleDocument(ctx: AuthContext, vehicleId: string, documentId: string) {
  assertTransportManage(ctx);
  try {
    await prisma.$transaction(async (tx) => {
      await lockVehicleTx(tx, vehicleId);
      const doc = await tx.vehicleDocument.findFirst({ where: { id: documentId, vehicleId, deletedAt: null }, select: { id: true, type: true, fileId: true, supersededAt: true } });
      if (!doc) throw new NotFoundError("Document not found.");
      await tx.vehicleDocument.update({ where: { id: doc.id }, data: { deletedAt: new Date(), version: { increment: 1 } } });
      await retireStoredFile(tx, ctx, doc.fileId);
      let restoredId: string | null = null;
      if (doc.supersededAt === null && doc.type !== "OTHER") {
        const previous = await tx.vehicleDocument.findFirst({ where: { vehicleId, type: doc.type, deletedAt: null, supersededAt: { not: null } }, orderBy: { supersededAt: "desc" }, select: { id: true } });
        if (previous) {
          await tx.vehicleDocument.update({ where: { id: previous.id }, data: { supersededAt: null, version: { increment: 1 } } });
          restoredId = previous.id;
        }
      }
      await audit(tx, actorOf(ctx), { action: "transport.vehicle_document.remove", entityType: "VehicleDocument", entityId: doc.id, before: { vehicleId, type: doc.type }, ...(restoredId ? { after: { restoredDocumentId: restoredId } } : {}) });
    });
  } catch (e) {
    busy(e);
  }
}
