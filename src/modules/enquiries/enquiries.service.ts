import { audit, type AuditActor } from "@/lib/audit";
import { prisma, type Tx } from "@/lib/db";
import { isTransactionBusy } from "@/lib/db-errors";
import { ConflictError, ForbiddenError, NotFoundError, ServiceBusyError, ValidationError } from "@/lib/errors";
import { hasPermission, scopeFor, type AuthContext } from "@/lib/rbac/authorize";
import { permissionHolderIdsTx } from "@/modules/identity/permission-holders.tx";
import { markMyNotificationReadByKey } from "@/modules/notifications/notifications.service";
import { canMoveTo, type EnquiryStatus } from "./enquiries.rules";
import type { EnquiryAssignInput, EnquiryListInput, EnquiryNoteInput, EnquiryStatusInput } from "./enquiries.schemas";

/**
 * Phase 8C-M3 — the ERP enquiry inbox (PHASE_8_PLAN §4). Enquiries are personal data from the public form:
 * - reading needs `enquiry.read` at ALL; every change needs `enquiry.manage` at ALL too; portal accounts never;
 * - "assigned to" is the existing `handled_by` column: a manager takes an enquiry or hands it to another manager;
 * - each write locks the row (FOR UPDATE), checks the version, increments it and is audited in the same transaction —
 *   the audit holds ids, statuses and whether the note changed, never names, phone numbers, emails or note text.
 */
const NOT_FOUND = "Enquiry not found.";
export const ENQUIRY_PAGE_SIZE = 25;

const actorOf = (ctx: AuthContext): AuditActor => ({ userId: ctx.userId, label: ctx.username, ipHash: ctx.ipHash, requestId: ctx.requestId });
const atAll = (ctx: AuthContext, key: "enquiry.read" | "enquiry.manage") => !ctx.portal && hasPermission(ctx, key) && scopeFor(ctx, key) === "ALL";

/** Pure: what this account may do in the inbox (pages use it to show controls; the services enforce it). */
export function enquiryAccess(ctx: AuthContext): { read: boolean; manage: boolean } {
  const read = atAll(ctx, "enquiry.read");
  return { read, manage: read && atAll(ctx, "enquiry.manage") };
}

function needRead(ctx: AuthContext): void {
  if (!enquiryAccess(ctx).read) throw new ForbiddenError();
}
function needManage(ctx: AuthContext): void {
  if (!enquiryAccess(ctx).manage) throw new ForbiddenError();
}

async function write<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
  try {
    return await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT set_config('lock_timeout', '5s', true) AS lock_timeout`;
      return fn(tx);
    });
  } catch (e) {
    if (isTransactionBusy(e)) throw new ServiceBusyError();
    throw e;
  }
}

async function lock(tx: Tx, id: string, version: number) {
  const [row] = await tx.$queryRaw<{ id: string; version: number; status: EnquiryStatus; handled_by_id: string | null; note: string | null }[]>`
    SELECT id, version, status::text AS status, handled_by_id, note FROM admission_enquiry WHERE id = ${id} FOR UPDATE`;
  if (!row) throw new NotFoundError(NOT_FOUND);
  if (row.version !== version) throw new ConflictError("This enquiry was changed by someone else. Reload it and try again.");
  return row;
}

// ───────────────────────────── reads ─────────────────────────────

/** Newest first, 25 per page; filter by status or "assigned to me". Contact details are not listed (only on the detail page). */
export async function listEnquiries(ctx: AuthContext, input: EnquiryListInput) {
  needRead(ctx);
  const page = input.page ?? 1;
  const where = { ...(input.status ? { status: input.status } : {}), ...(input.mine ? { handledById: ctx.userId } : {}) };
  const [rows, total, counts] = await Promise.all([
    prisma.admissionEnquiry.findMany({
      where,
      orderBy: [{ createdAt: "desc" }, { id: "asc" }],
      skip: (page - 1) * ENQUIRY_PAGE_SIZE,
      take: ENQUIRY_PAGE_SIZE,
      select: { id: true, childName: true, classSought: true, status: true, createdAt: true, handledBy: { select: { displayName: true } } },
    }),
    prisma.admissionEnquiry.count({ where }),
    prisma.admissionEnquiry.groupBy({ by: ["status"], _count: { _all: true } }),
  ]);
  const byStatus = { NEW: 0, CONTACTED: 0, CLOSED: 0 } as Record<EnquiryStatus, number>;
  for (const c of counts) byStatus[c.status] = c._count._all;
  return {
    rows: rows.map((r) => ({ id: r.id, childName: r.childName, classSought: r.classSought, status: r.status, createdAt: r.createdAt, assignee: r.handledBy?.displayName ?? null })),
    total,
    page,
    pageSize: ENQUIRY_PAGE_SIZE,
    byStatus,
  };
}

/** One enquiry with its contact details. Opening it marks this user's inbox alert for it read. */
export async function getEnquiry(ctx: AuthContext, id: string) {
  needRead(ctx);
  const e = await prisma.admissionEnquiry.findUnique({
    where: { id },
    select: {
      id: true, guardianName: true, phone: true, email: true, childName: true, classSought: true, message: true, status: true, note: true,
      handledById: true, handledAt: true, closedAt: true, createdAt: true, updatedAt: true, version: true, handledBy: { select: { displayName: true } },
    },
  });
  if (!e) throw new NotFoundError(NOT_FOUND);
  await markMyNotificationReadByKey(ctx, `enquiry:${e.id}`).catch(() => undefined);
  const { handledBy, ...rest } = e;
  return { ...rest, assignee: handledBy?.displayName ?? null };
}

/** The people an enquiry can be assigned to: active staff accounts holding `enquiry.manage` at ALL (bounded). */
export async function listEnquiryAssignees(ctx: AuthContext) {
  needManage(ctx);
  const ids = await permissionHolderIdsTx(prisma, "enquiry.manage");
  if (ids.length === 0) return [];
  return prisma.user.findMany({ where: { id: { in: ids } }, orderBy: [{ displayName: "asc" }, { id: "asc" }], select: { id: true, displayName: true } });
}

// ───────────────────────────── writes ─────────────────────────────

/** NEW → CONTACTED / CLOSED, CONTACTED → CLOSED, CLOSED → CONTACTED (reopen). Closing stamps `closedAt` (retention counts from it). */
export async function setEnquiryStatus(ctx: AuthContext, input: EnquiryStatusInput) {
  needManage(ctx);
  return write(async (tx) => {
    const e = await lock(tx, input.id, input.version);
    if (e.status === input.status) return { unchanged: true };
    if (!canMoveTo(e.status, input.status)) throw new ValidationError(`An enquiry can't go from ${e.status.toLowerCase()} to ${input.status.toLowerCase()}.`);
    const now = new Date();
    await tx.admissionEnquiry.update({
      where: { id: e.id },
      data: {
        status: input.status,
        closedAt: input.status === "CLOSED" ? now : null,
        // Whoever acts on an unassigned enquiry takes it.
        ...(e.handled_by_id ? {} : { handledById: ctx.userId, handledAt: now }),
        version: { increment: 1 },
      },
    });
    await audit(tx, actorOf(ctx), { action: "enquiry.status", entityType: "AdmissionEnquiry", entityId: e.id, before: { status: e.status }, after: { status: input.status, ...(e.handled_by_id ? {} : { assigneeId: ctx.userId }) } });
    return { unchanged: false };
  });
}

/** Assign to a manager (or "" = unassign). The assignee must hold `enquiry.manage` at ALL on an active staff account. */
export async function assignEnquiry(ctx: AuthContext, input: EnquiryAssignInput) {
  needManage(ctx);
  const assigneeId = input.assigneeId || null;
  if (assigneeId && !(await permissionHolderIdsTx(prisma, "enquiry.manage")).includes(assigneeId)) throw new ValidationError("Choose someone who handles admission enquiries.");
  return write(async (tx) => {
    const e = await lock(tx, input.id, input.version);
    if (e.handled_by_id === assigneeId) return { unchanged: true };
    // Re-checked under the lock: the account may have been switched off since the list was read.
    if (assigneeId) {
      const ok = await tx.user.findFirst({ where: { id: assigneeId, isActive: true, deletedAt: null, guardianId: null, studentId: null }, select: { id: true } });
      if (!ok) throw new ValidationError("Choose someone who handles admission enquiries.");
    }
    await tx.admissionEnquiry.update({ where: { id: e.id }, data: { handledById: assigneeId, handledAt: assigneeId ? new Date() : null, version: { increment: 1 } } });
    await audit(tx, actorOf(ctx), { action: "enquiry.assign", entityType: "AdmissionEnquiry", entityId: e.id, before: { assigneeId: e.handled_by_id }, after: { assigneeId } });
    return { unchanged: false };
  });
}

/** The internal follow-up note (never shown publicly). Audited as "note changed", without its text. */
export async function saveEnquiryNote(ctx: AuthContext, input: EnquiryNoteInput) {
  needManage(ctx);
  const note = input.note ?? null;
  return write(async (tx) => {
    const e = await lock(tx, input.id, input.version);
    if ((e.note ?? null) === note) return { unchanged: true };
    await tx.admissionEnquiry.update({ where: { id: e.id }, data: { note, ...(e.handled_by_id ? {} : { handledById: ctx.userId, handledAt: new Date() }), version: { increment: 1 } } });
    await audit(tx, actorOf(ctx), { action: "enquiry.note", entityType: "AdmissionEnquiry", entityId: e.id, after: { noteChanged: true, noteLength: note?.length ?? 0, ...(e.handled_by_id ? {} : { assigneeId: ctx.userId }) } });
    return { unchanged: false };
  });
}
