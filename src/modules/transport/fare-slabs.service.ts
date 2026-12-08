import { prisma, type Tx } from "@/lib/db";
import { audit, type AuditActor } from "@/lib/audit";
import { isTransactionBusy, isUniqueViolationOf } from "@/lib/db-errors";
import { ConflictError, NotFoundError, ServiceBusyError, ValidationError } from "@/lib/errors";
import { moneyString, sumMoney } from "@/lib/money";
import type { AuthContext } from "@/lib/rbac/authorize";
import { lockSessionShared } from "@/modules/academic/academic.tx";
import { resyncStudentChargesTx, type SlabAmounts } from "./allocation-sync.tx";
import { nameKeyOf } from "./transport-rules";
import { assertTransportManage, assertTransportRead } from "./transport.policy";
import type { CreateFareSlabInput, FareSlabActiveInput, UpdateFareSlabInput } from "./transport.schemas";
import { setLockTimeout } from "./transport.tx";

/**
 * Phase 7A-M4 — fare slabs (zones) per session (O3, O5). `transport.read` lists; `transport.manage` writes. An amount
 * change re-prices the UN-INVOICED transport charges of every student with an allocation on the slab, in the same
 * transaction (O5), after a preview that runs the very same sync without writing. Issued invoices never change.
 *
 * Lock order (plan §2.7, with the session first as everywhere in transport): academic_session FOR SHARE → slab row
 * FOR UPDATE → allocations (read) → fees `lockFeeSetup` → sync per student.
 */
const actorOf = (ctx: AuthContext): AuditActor => ({ userId: ctx.userId, label: ctx.username, ipHash: ctx.ipHash, requestId: ctx.requestId });
const NAME_KEY = { index: "transport_fare_slab_academic_session_id_name_key_key", fields: ["academic_session_id", "name_key"] };
/** Plan §2.2: a fare change re-syncs at most this many students in one transaction. */
export const MAX_RESYNC_STUDENTS = 2000;

const fail = (e: unknown): never => {
  if (isTransactionBusy(e)) throw new ServiceBusyError();
  if (isUniqueViolationOf(e, NAME_KEY)) throw new ValidationError("A slab with this name already exists in the session.", [{ path: "name", message: "Already used." }]);
  throw e;
};

async function writableSession(tx: Tx, academicSessionId: string) {
  const status = await lockSessionShared(tx, academicSessionId);
  if (status === "CLOSED") throw new ConflictError("This academic session is closed.");
}

export async function listFareSlabs(ctx: AuthContext, academicSessionId: string) {
  assertTransportRead(ctx);
  const rows = await prisma.transportFareSlab.findMany({
    where: { academicSessionId },
    orderBy: [{ isActive: "desc" }, { name: "asc" }],
    take: 200,
    select: { id: true, name: true, amount: true, oneWayAmount: true, isActive: true, version: true, _count: { select: { stops: { where: { isActive: true } } } } },
  });
  return rows.map((r) => ({ id: r.id, name: r.name, amount: moneyString(r.amount.toString()), oneWayAmount: r.oneWayAmount === null ? null : moneyString(r.oneWayAmount.toString()), isActive: r.isActive, version: r.version, activeStops: r._count.stops }));
}

export async function createFareSlab(ctx: AuthContext, input: CreateFareSlabInput) {
  assertTransportManage(ctx);
  try {
    return await prisma.$transaction(async (tx) => {
      await setLockTimeout(tx);
      await writableSession(tx, input.academicSessionId);
      const row = await tx.transportFareSlab.create({
        data: { academicSessionId: input.academicSessionId, name: input.name, nameKey: nameKeyOf(input.name), amount: input.amount, oneWayAmount: input.oneWayAmount },
        select: { id: true },
      });
      await audit(tx, actorOf(ctx), { action: "transport.slab.create", entityType: "TransportFareSlab", entityId: row.id, after: { academicSessionId: input.academicSessionId, name: input.name, amount: moneyString(input.amount), oneWayAmount: input.oneWayAmount && moneyString(input.oneWayAmount) } });
      return row;
    });
  } catch (e) {
    return fail(e);
  }
}

/** Session (shared, first — the order every transport write uses) → slab row FOR UPDATE. `writable` refuses a closed session. */
async function lockSlab(tx: Tx, id: string, version: number, writable = false) {
  await setLockTimeout(tx);
  const peek = await tx.transportFareSlab.findUnique({ where: { id }, select: { academicSessionId: true } });
  if (!peek) throw new NotFoundError("Fare slab not found.");
  const status = await lockSessionShared(tx, peek.academicSessionId);
  if (writable && status === "CLOSED") throw new ConflictError("This academic session is closed.");
  const rows = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM transport_fare_slab WHERE id = ${id} FOR UPDATE`;
  if (rows.length === 0) throw new NotFoundError("Fare slab not found.");
  const s = await tx.transportFareSlab.findUniqueOrThrow({ where: { id }, select: { id: true, academicSessionId: true, name: true, amount: true, oneWayAmount: true, isActive: true, version: true } });
  if (s.version !== version) throw new ConflictError("Someone else changed this fare slab. Reload and try again.");
  return s;
}

/** Students with any allocation (live or ended) at a stop of this slab — their un-invoiced charges may change. */
async function affectedStudents(tx: Tx, slabId: string): Promise<string[]> {
  const rows = await tx.studentTransport.findMany({ where: { stop: { fareSlabId: slabId } }, distinct: ["studentId"], orderBy: { studentId: "asc" }, take: MAX_RESYNC_STUDENTS + 1, select: { studentId: true } });
  if (rows.length > MAX_RESYNC_STUDENTS) throw new ConflictError(`More than ${MAX_RESYNC_STUDENTS} students use this slab — split it before changing the fare.`);
  return rows.map((r) => r.studentId);
}

export type FareChangeSummary = { students: number; chargesCreated: number; chargesRemoved: number; amountAdded: string; amountRemoved: string };

async function resyncSlab(tx: Tx, actor: AuditActor, slab: { id: string; academicSessionId: string }, next: SlabAmounts, dryRun: boolean): Promise<FareChangeSummary> {
  const students = await affectedStudents(tx, slab.id);
  const override = new Map([[slab.id, next]]);
  let chargesCreated = 0;
  let chargesRemoved = 0;
  const added: string[] = [];
  const removed: string[] = [];
  for (const studentId of students) {
    const r = await resyncStudentChargesTx(tx, actor, studentId, slab.academicSessionId, { dryRun, slabOverride: override });
    chargesCreated += r.created;
    chargesRemoved += r.removed;
    added.push(r.amountAdded);
    removed.push(r.amountRemoved);
  }
  return { students: students.length, chargesCreated, chargesRemoved, amountAdded: moneyString(sumMoney(added)), amountRemoved: moneyString(sumMoney(removed)) };
}

/** O5 "preview first": exactly the sync the update would run, without writing (same transaction shape, rolled back). */
export async function previewFareSlabChange(ctx: AuthContext, input: UpdateFareSlabInput): Promise<FareChangeSummary> {
  assertTransportManage(ctx);
  try {
    return await prisma.$transaction(
      async (tx) => {
        const s = await lockSlab(tx, input.id, input.version);
        return resyncSlab(tx, actorOf(ctx), s, { amount: input.amount, oneWayAmount: input.oneWayAmount }, true);
      },
      { timeout: 60_000 },
    );
  } catch (e) {
    return fail(e);
  }
}

export async function updateFareSlab(ctx: AuthContext, input: UpdateFareSlabInput): Promise<FareChangeSummary> {
  assertTransportManage(ctx);
  try {
    return await prisma.$transaction(
      async (tx) => {
        const s = await lockSlab(tx, input.id, input.version, true);
        await tx.transportFareSlab.update({ where: { id: s.id }, data: { name: input.name, nameKey: nameKeyOf(input.name), amount: input.amount, oneWayAmount: input.oneWayAmount, version: { increment: 1 } } });
        const sameOneWay = s.oneWayAmount === null ? input.oneWayAmount === null : input.oneWayAmount !== null && s.oneWayAmount.eq(input.oneWayAmount);
        const amountChanged = !s.amount.eq(input.amount) || !sameOneWay;
        const summary = amountChanged ? await resyncSlab(tx, actorOf(ctx), s, { amount: input.amount, oneWayAmount: input.oneWayAmount }, false) : { students: 0, chargesCreated: 0, chargesRemoved: 0, amountAdded: "0.00", amountRemoved: "0.00" };
        await audit(tx, actorOf(ctx), {
          action: "transport.slab.update",
          entityType: "TransportFareSlab",
          entityId: s.id,
          before: { name: s.name, amount: moneyString(s.amount.toString()), oneWayAmount: s.oneWayAmount && moneyString(s.oneWayAmount.toString()) },
          after: { name: input.name, amount: moneyString(input.amount), oneWayAmount: input.oneWayAmount && moneyString(input.oneWayAmount), ...summary },
        });
        return summary;
      },
      { timeout: 60_000 },
    );
  } catch (e) {
    return fail(e);
  }
}

/** Deactivate only when no active stop uses the slab (stops must point to an active fare). */
export async function setFareSlabActive(ctx: AuthContext, input: FareSlabActiveInput) {
  assertTransportManage(ctx);
  try {
    await prisma.$transaction(async (tx) => {
      const s = await lockSlab(tx, input.id, input.version);
      if (s.isActive === input.isActive) return;
      if (!input.isActive && (await tx.transportStop.count({ where: { fareSlabId: s.id, isActive: true } })) > 0) throw new ConflictError("Active stops use this slab. Move them to another slab first.");
      await tx.transportFareSlab.update({ where: { id: s.id }, data: { isActive: input.isActive, version: { increment: 1 } } });
      await audit(tx, actorOf(ctx), { action: "transport.slab.active", entityType: "TransportFareSlab", entityId: s.id, before: { isActive: s.isActive }, after: { isActive: input.isActive } });
    });
  } catch (e) {
    fail(e);
  }
}
