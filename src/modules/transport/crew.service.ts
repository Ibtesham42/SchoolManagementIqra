import { prisma, type Tx } from "@/lib/db";
import { audit, type AuditActor } from "@/lib/audit";
import { isTransactionBusy, isUniqueViolationOf } from "@/lib/db-errors";
import { ConflictError, NotFoundError, ServiceBusyError, ValidationError } from "@/lib/errors";
import { stripDocumentImageMetadata } from "@/lib/images/photo";
import type { AuthContext } from "@/lib/rbac/authorize";
import { detectFileType } from "@/lib/storage/file-types";
import { discardUpload, prepareUpload, readStoredFile, recordUpload, retireStoredFile, type PreparedUpload } from "@/modules/files/files.service";
import { crewEligibleEmployeesTx, ELIGIBLE_TRANSPORT_CREW_EMPLOYEE, lockEligibleCrewEmployee } from "@/modules/hr/hr.tx";
import { maskLicence } from "./transport-rules";
import { assertTransportManage, assertTransportRead, canSeeLicence } from "./transport.policy";
import type { CrewActiveInput, CreateCrewInput, UpdateCrewInput } from "./transport.schemas";
import { setLockTimeout } from "./transport.tx";

/**
 * Phase 7A-M2 — drivers, conductors and attendants (O8). A crew member is an ACTIVE NON_TEACHING employee (directory
 * tier only: name, code, work phone) or an external person from an agency (name, agency phone, agency). A DRIVER has a
 * licence number and expiry (DB CHECK) and an optional licence scan.
 *
 * Personal data: the licence number is masked for everyone but `transport.manage` (ALL); the scan is readable only with
 * `transport.manage`; audit entries carry ids, role, kind and the expiry date — never the licence number, the name or
 * the phone (`lib/audit` also redacts `licenceNo`).
 */
const actorOf = (ctx: AuthContext): AuditActor => ({ userId: ctx.userId, label: ctx.username, ipHash: ctx.ipHash, requestId: ctx.requestId });
const EMPLOYEE_KEY = { index: "transport_crew_employee_id_key", fields: ["employee_id"] };
const LICENCE_KEY = { index: "transport_crew_active_licence_key", fields: ["licence_no"] };
export const CREW_OWNER_TYPE = "TransportCrew";
const LICENCE_PURPOSE = "transport.crew_licence" as const;
const asDate = (d: string | null) => (d === null ? null : new Date(`${d}T00:00:00.000Z`));

const busy = (e: unknown): never => {
  if (isTransactionBusy(e)) throw new ServiceBusyError();
  if (isUniqueViolationOf(e, EMPLOYEE_KEY)) throw new ValidationError("This staff member is already in the crew list.", [{ path: "employeeId", message: "Already in the crew list." }]);
  if (isUniqueViolationOf(e, LICENCE_KEY)) throw new ValidationError("Another active crew member has this licence number.", [{ path: "licenceNo", message: "Already recorded." }]);
  throw e;
};

const CREW_SELECT = {
  id: true,
  role: true,
  employeeId: true,
  externalName: true,
  externalPhone: true,
  agency: true,
  licenceNo: true,
  licenceExpiresOn: true,
  licenceFileId: true,
  isActive: true,
  version: true,
  // KI-114: status and staff type are read only to flag staff crew who are no longer eligible (never shown as such).
  employee: { select: { fullName: true, employeeCode: true, workPhone: true, employmentStatus: true, staffType: true, deletedAt: true } },
} as const;
type CrewRow = {
  id: string;
  role: "DRIVER" | "CONDUCTOR" | "ATTENDANT";
  employeeId: string | null;
  externalName: string | null;
  externalPhone: string | null;
  agency: string | null;
  licenceNo: string | null;
  licenceExpiresOn: Date | null;
  licenceFileId: string | null;
  isActive: boolean;
  version: number;
  employee: { fullName: string; employeeCode: string; workPhone: string | null; employmentStatus: string; staffType: string; deletedAt: Date | null } | null;
};

/** The shape every caller gets: display name and contact resolved; licence masked unless the caller may see it. */
export function toCrewView(r: CrewRow, fullLicence: boolean) {
  return {
    id: r.id,
    role: r.role,
    kind: r.employeeId ? ("EMPLOYEE" as const) : ("EXTERNAL" as const),
    employeeId: r.employeeId,
    employeeCode: r.employee?.employeeCode ?? null,
    name: r.employee?.fullName ?? r.externalName ?? "",
    phone: r.employee ? r.employee.workPhone : r.externalPhone,
    agency: r.agency,
    licence: r.licenceNo === null ? null : fullLicence ? r.licenceNo : maskLicence(r.licenceNo),
    licenceExpiresOn: r.licenceExpiresOn,
    hasLicenceScan: r.licenceFileId !== null,
    isActive: r.isActive,
    version: r.version,
    /** KI-114: a staff crew member who left, was removed or became teaching staff (route assignment refuses them). */
    staffIneligible: r.employee !== null && (r.employee.deletedAt !== null || r.employee.employmentStatus !== ELIGIBLE_TRANSPORT_CREW_EMPLOYEE.employmentStatus || r.employee.staffType !== ELIGIBLE_TRANSPORT_CREW_EMPLOYEE.staffType),
  };
}
export type CrewView = ReturnType<typeof toCrewView>;

export async function listCrew(ctx: AuthContext, filter: { includeInactive?: boolean } = {}): Promise<CrewView[]> {
  assertTransportRead(ctx);
  const rows = await prisma.transportCrew.findMany({
    where: filter.includeInactive ? {} : { isActive: true },
    orderBy: [{ isActive: "desc" }, { role: "asc" }, { createdAt: "asc" }],
    take: 500,
    select: CREW_SELECT,
  });
  const full = canSeeLicence(ctx);
  return rows.map((r) => toCrewView(r, full));
}

export async function getCrew(ctx: AuthContext, id: string) {
  assertTransportRead(ctx);
  const r = await prisma.transportCrew.findUnique({
    where: { id },
    select: {
      ...CREW_SELECT,
      routesDriven: { where: { isActive: true }, select: { id: true, code: true, name: true, academicSession: { select: { name: true } } }, take: 20 },
      routesAttended: { where: { isActive: true }, select: { id: true, code: true, name: true, academicSession: { select: { name: true } } }, take: 20 },
    },
  });
  if (!r) throw new NotFoundError("Crew member not found.");
  return { ...toCrewView(r, canSeeLicence(ctx)), routes: [...r.routesDriven.map((x) => ({ ...x, as: "Driver" })), ...r.routesAttended.map((x) => ({ ...x, as: "Attendant" }))] };
}

/** Staff a manager may pick as crew (ACTIVE, NON_TEACHING; name and code only). */
export async function searchCrewEmployees(ctx: AuthContext, query: string) {
  assertTransportManage(ctx);
  return prisma.$transaction((tx) => crewEligibleEmployeesTx(tx, query, 200));
}

function crewData(input: CreateCrewInput) {
  const employee = input.kind === "EMPLOYEE";
  return {
    role: input.role,
    employeeId: employee ? input.employeeId : null,
    externalName: employee ? null : input.externalName,
    externalPhone: employee ? null : input.externalPhone,
    agency: employee ? null : input.agency,
    licenceNo: input.licenceNo,
    licenceExpiresOn: asDate(input.licenceExpiresOn),
  };
}
const auditFacts = (input: CreateCrewInput) => ({ role: input.role, kind: input.kind, employeeId: input.kind === "EMPLOYEE" ? input.employeeId : null, hasLicence: input.licenceNo !== null, licenceExpiresOn: input.licenceExpiresOn });

export async function createCrew(ctx: AuthContext, input: CreateCrewInput) {
  assertTransportManage(ctx);
  try {
    return await prisma.$transaction(async (tx) => {
      await setLockTimeout(tx);
      if (input.kind === "EMPLOYEE") await lockEligibleCrewEmployee(tx, input.employeeId);
      const c = await tx.transportCrew.create({ data: crewData(input), select: { id: true } });
      await audit(tx, actorOf(ctx), { action: "transport.crew.create", entityType: "TransportCrew", entityId: c.id, after: auditFacts(input) });
      return c;
    });
  } catch (e) {
    return busy(e);
  }
}

async function lockCrew(tx: Tx, id: string) {
  await setLockTimeout(tx);
  const rows = await tx.$queryRaw<{ id: string; version: number; is_active: boolean; role: string; employee_id: string | null; licence_no: string | null; licence_file_id: string | null }[]>`
    SELECT id, version, is_active, role::text AS role, employee_id, licence_no, licence_file_id FROM transport_crew WHERE id = ${id} FOR UPDATE`;
  if (rows.length === 0) throw new NotFoundError("Crew member not found.");
  return rows[0];
}

/** A crew member still assigned to an active route can't stop being a driver / be deactivated (assign someone else first). */
async function assertNotOnActiveRoute(tx: Tx, crewId: string, as: "driver" | "any") {
  const where = as === "driver" ? { driverCrewId: crewId, isActive: true } : { isActive: true, OR: [{ driverCrewId: crewId }, { attendantCrewId: crewId }] };
  const route = await tx.transportRoute.findFirst({ where, select: { code: true } });
  if (route) throw new ConflictError(`This person is assigned to route ${route.code}. Assign someone else to the route first.`);
}

export async function updateCrew(ctx: AuthContext, input: UpdateCrewInput) {
  assertTransportManage(ctx);
  const { id, version, ...rest } = input;
  try {
    await prisma.$transaction(async (tx) => {
      await setLockTimeout(tx);
      // Employee lock first (§2.7 order: other modules' rows before transport rows).
      if (rest.kind === "EMPLOYEE") await lockEligibleCrewEmployee(tx, rest.employeeId);
      const locked = await lockCrew(tx, id);
      if (locked.version !== version) throw new ConflictError("Someone else changed this crew member. Reload and try again.");
      // Security review 7A-M2 M-1: a crew record keeps its person (its scan and route history belong to them). To
      // replace someone, add a new crew member and deactivate this one.
      const nextEmployee = rest.kind === "EMPLOYEE" ? rest.employeeId : null;
      if (locked.employee_id !== nextEmployee) throw new ValidationError("A crew record can't be moved to another person. Add a new crew member and deactivate this one.", [{ path: "employeeId", message: "Can't be changed." }]);
      if (locked.role === "DRIVER" && rest.role !== "DRIVER") await assertNotOnActiveRoute(tx, id, "driver");
      // A changed or removed licence number retires the old scan (it no longer matches the record).
      const dropScan = locked.licence_file_id !== null && rest.licenceNo !== locked.licence_no;
      await tx.transportCrew.update({ where: { id }, data: { ...crewData(rest), ...(dropScan ? { licenceFileId: null } : {}), version: { increment: 1 } } });
      if (dropScan) await retireStoredFile(tx, ctx, locked.licence_file_id!);
      await audit(tx, actorOf(ctx), {
        action: "transport.crew.update",
        entityType: "TransportCrew",
        entityId: id,
        before: { role: locked.role, employeeId: locked.employee_id, hasLicence: locked.licence_no !== null, hasLicenceScan: locked.licence_file_id !== null },
        after: { ...auditFacts(rest), hasLicenceScan: locked.licence_file_id !== null && !dropScan },
      });
    });
  } catch (e) {
    busy(e);
  }
}

export async function setCrewActive(ctx: AuthContext, input: CrewActiveInput) {
  assertTransportManage(ctx);
  try {
    await prisma.$transaction(async (tx) => {
      await setLockTimeout(tx);
      const pre = await tx.transportCrew.findUnique({ where: { id: input.id }, select: { employeeId: true } });
      if (!pre) throw new NotFoundError("Crew member not found.");
      if (input.isActive && pre.employeeId) await lockEligibleCrewEmployee(tx, pre.employeeId); // still ACTIVE, NON_TEACHING
      const locked = await lockCrew(tx, input.id);
      if (locked.version !== input.version || locked.employee_id !== pre.employeeId) throw new ConflictError("Someone else changed this crew member. Reload and try again.");
      if (locked.is_active === input.isActive) return;
      if (!input.isActive) await assertNotOnActiveRoute(tx, input.id, "any");
      await tx.transportCrew.update({ where: { id: input.id }, data: { isActive: input.isActive, version: { increment: 1 } } });
      await audit(tx, actorOf(ctx), { action: input.isActive ? "transport.crew.activate" : "transport.crew.deactivate", entityType: "TransportCrew", entityId: input.id });
    });
  } catch (e) {
    busy(e);
  }
}

/** Uploads (or replaces) a driver's licence scan — `transport.manage` only; the previous scan's file is retired. */
export async function addCrewLicenceScan(ctx: AuthContext, crewId: string, file: { bytes: Uint8Array; fileName: string }) {
  assertTransportManage(ctx);
  const crew = await prisma.transportCrew.findUnique({ where: { id: crewId }, select: { id: true, licenceNo: true } });
  if (!crew) throw new NotFoundError("Crew member not found.");
  if (!crew.licenceNo) throw new ValidationError("Enter the licence number before adding a scan.", [{ path: "file", message: "No licence number recorded." }]);
  let bytes = file.bytes;
  const detected = detectFileType(bytes);
  if (detected === "image/jpeg" || detected === "image/png") bytes = await stripDocumentImageMetadata(bytes, detected);
  // Owner = the crew row (fixed id); prepareUpload gives every upload a fresh random storage key.
  const prepared: PreparedUpload = await prepareUpload(ctx, LICENCE_PURPOSE, bytes, file.fileName, { type: CREW_OWNER_TYPE, id: crewId });
  try {
    await prisma.$transaction(async (tx) => {
      const locked = await lockCrew(tx, crewId);
      if (!locked.licence_no) throw new ValidationError("Enter the licence number before adding a scan.", [{ path: "file", message: "No licence number recorded." }]);
      const stored = await recordUpload(tx, ctx, prepared);
      await tx.transportCrew.update({ where: { id: crewId }, data: { licenceFileId: stored.id, version: { increment: 1 } } });
      if (locked.licence_file_id) await retireStoredFile(tx, ctx, locked.licence_file_id);
      await audit(tx, actorOf(ctx), { action: locked.licence_file_id ? "transport.crew.licence_scan.replace" : "transport.crew.licence_scan.upload", entityType: "TransportCrew", entityId: crewId, after: { mimeType: prepared.mimeType, sizeBytes: prepared.sizeBytes } });
    });
  } catch (e) {
    await discardUpload(prepared);
    busy(e);
  }
}

export async function readCrewLicenceScan(ctx: AuthContext, crewId: string) {
  assertTransportManage(ctx);
  const crew = await prisma.transportCrew.findUnique({ where: { id: crewId }, select: { licenceFileId: true } });
  if (!crew?.licenceFileId) throw new NotFoundError("Scan not found.");
  return readStoredFile(ctx, crew.licenceFileId, { purpose: LICENCE_PURPOSE, owner: { type: CREW_OWNER_TYPE, id: crewId } });
}
