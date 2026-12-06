import { prisma, type Tx } from "@/lib/db";
import { audit, type AuditActor } from "@/lib/audit";
import { isTransactionBusy, isUniqueViolationOf } from "@/lib/db-errors";
import { ConflictError, NotFoundError, ServiceBusyError, ValidationError } from "@/lib/errors";
import type { AuthContext } from "@/lib/rbac/authorize";
import { assertTransportManage, assertTransportRead } from "./transport.policy";
import type { CreateVehicleInput, UpdateVehicleInput, VehicleStatusInput } from "./transport.schemas";
import { lockRoutesTx, lockVehicleTx, maxSeatsTakenTx } from "./transport.tx";

/**
 * Phase 7A-M2 — vehicles (PHASE_7_PLAN.md §5 migration E, O6, O7). `transport.read` (ALL) lists and views;
 * `transport.manage` (ALL) creates, edits, changes status and removes. The registration number is canonical (one live
 * vehicle per number, DB partial unique). Seat changes re-check the routes the vehicle serves under the route locks:
 * fewer seats than a route's cap or than students already allocated is refused (O6, no override).
 */
const actorOf = (ctx: AuthContext): AuditActor => ({ userId: ctx.userId, label: ctx.username, ipHash: ctx.ipHash, requestId: ctx.requestId });
const REG_KEY = { index: "transport_vehicle_live_reg_key", fields: ["registration_no"] };

const busy = (e: unknown): never => {
  if (isTransactionBusy(e)) throw new ServiceBusyError();
  if (isUniqueViolationOf(e, REG_KEY)) throw new ValidationError("A vehicle with this registration number already exists.", [{ path: "registrationNo", message: "Already registered." }]);
  throw e;
};

const LIST_SELECT = { id: true, registrationNo: true, label: true, kind: true, seatingCapacity: true, ownership: true, contractorName: true, status: true, version: true } as const;

export async function listVehicles(ctx: AuthContext, filter: { includeRetired?: boolean } = {}) {
  assertTransportRead(ctx);
  return prisma.transportVehicle.findMany({
    where: { deletedAt: null, ...(filter.includeRetired ? {} : { status: { not: "RETIRED" } }) },
    orderBy: [{ status: "asc" }, { label: "asc" }],
    take: 500, // a school fleet; bounded
    select: LIST_SELECT,
  });
}

export async function getVehicle(ctx: AuthContext, id: string) {
  assertTransportRead(ctx);
  const v = await prisma.transportVehicle.findFirst({
    where: { id, deletedAt: null },
    select: {
      ...LIST_SELECT,
      createdAt: true,
      routes: { where: { isActive: true }, orderBy: { code: "asc" }, take: 50, select: { id: true, code: true, name: true, seatCap: true, academicSession: { select: { id: true, name: true, status: true } } } },
    },
  });
  if (!v) throw new NotFoundError("Vehicle not found.");
  return v;
}

export async function createVehicle(ctx: AuthContext, input: CreateVehicleInput) {
  assertTransportManage(ctx);
  try {
    return await prisma.$transaction(async (tx) => {
      const v = await tx.transportVehicle.create({ data: input, select: { id: true } });
      await audit(tx, actorOf(ctx), { action: "transport.vehicle.create", entityType: "TransportVehicle", entityId: v.id, after: input });
      return v;
    });
  } catch (e) {
    return busy(e);
  }
}

export async function updateVehicle(ctx: AuthContext, input: UpdateVehicleInput) {
  assertTransportManage(ctx);
  const { id, version, ...data } = input;
  try {
    await prisma.$transaction(async (tx) => {
      const locked = await lockVehicleTx(tx, id);
      if (locked.version !== version) throw new ConflictError("Someone else changed this vehicle. Reload and try again.");
      const before = await tx.transportVehicle.findUniqueOrThrow({ where: { id }, select: { registrationNo: true, label: true, kind: true, seatingCapacity: true, ownership: true, contractorName: true } });
      if (data.seatingCapacity < before.seatingCapacity) await assertSeatsStillFit(tx, id, data.seatingCapacity);
      await tx.transportVehicle.update({ where: { id }, data: { ...data, version: { increment: 1 } } });
      await audit(tx, actorOf(ctx), { action: "transport.vehicle.update", entityType: "TransportVehicle", entityId: id, before, after: data });
    });
  } catch (e) {
    busy(e);
  }
}

/** Fewer seats than a route's cap, or than students already allocated on any route the vehicle serves → refused. */
async function assertSeatsStillFit(tx: Tx, vehicleId: string, seats: number) {
  const routeIds = (await tx.transportRoute.findMany({ where: { vehicleId, isActive: true }, select: { id: true }, take: 200 })).map((r) => r.id);
  const routes = await lockRoutesTx(tx, routeIds);
  if (routes.some((r) => r.seatCap !== null && r.seatCap > seats)) throw new ConflictError(`A route using this vehicle has a seat limit above ${seats}. Lower the route's seat limit first.`);
  const taken = await maxSeatsTakenTx(tx, routeIds);
  if (taken > seats) throw new ConflictError(`${taken} students are allocated on a route using this vehicle — more than ${seats} seats.`);
}

/** ACTIVE ⇄ OUT_OF_SERVICE (warn-not-block, O7); RETIRED only once no active route uses the vehicle. */
export async function setVehicleStatus(ctx: AuthContext, input: VehicleStatusInput) {
  assertTransportManage(ctx);
  try {
    await prisma.$transaction(async (tx) => {
      const locked = await lockVehicleTx(tx, input.id);
      if (locked.version !== input.version) throw new ConflictError("Someone else changed this vehicle. Reload and try again.");
      if (locked.status === input.status) return;
      if (input.status === "RETIRED" && (await tx.transportRoute.count({ where: { vehicleId: input.id, isActive: true } })) > 0) {
        throw new ConflictError("This vehicle still runs a route. Assign another vehicle to the route first.");
      }
      await tx.transportVehicle.update({ where: { id: input.id }, data: { status: input.status, version: { increment: 1 } } });
      await audit(tx, actorOf(ctx), { action: "transport.vehicle.status", entityType: "TransportVehicle", entityId: input.id, before: { status: locked.status }, after: { status: input.status } });
    });
  } catch (e) {
    busy(e);
  }
}

/**
 * Removes a vehicle entered by mistake (soft delete). Refused once any route (of any session) has used it or it has
 * documents — retire it instead, so history stays readable.
 */
export async function removeVehicle(ctx: AuthContext, input: { id: string; version: number }) {
  assertTransportManage(ctx);
  try {
    await prisma.$transaction(async (tx) => {
      const locked = await lockVehicleTx(tx, input.id);
      if (locked.version !== input.version) throw new ConflictError("Someone else changed this vehicle. Reload and try again.");
      const [routes, docs] = await Promise.all([tx.transportRoute.count({ where: { vehicleId: input.id } }), tx.vehicleDocument.count({ where: { vehicleId: input.id, deletedAt: null } })]);
      if (routes > 0 || docs > 0) throw new ConflictError("This vehicle has routes or documents. Retire it instead.");
      await tx.transportVehicle.update({ where: { id: input.id }, data: { deletedAt: new Date(), version: { increment: 1 } } });
      await audit(tx, actorOf(ctx), { action: "transport.vehicle.remove", entityType: "TransportVehicle", entityId: input.id });
    });
  } catch (e) {
    busy(e);
  }
}
