import { prisma } from "@/lib/db";
import { ForbiddenError } from "@/lib/errors";
import { todayInTimeZone } from "@/lib/format";
import type { AuthContext } from "@/lib/rbac/authorize";
import { getSchoolTimezone } from "@/modules/settings/settings.public";
import { canEditTransportSettings, readTransportSettingsTx } from "@/modules/settings/settings.service";
import { ELIGIBLE_TRANSPORT_CREW_EMPLOYEE } from "@/modules/hr/hr.tx";
import { expiryState, type ExpiryState } from "./transport-rules";
import { assertTransportRead } from "./transport.policy";

/**
 * Phase 7A-M2 — the transport dashboard (O7, §2.8): fleet counts and live panels of documents and driver licences that
 * are expired or inside the alert window (default 30 days; settings), plus mandatory document types a running vehicle
 * has no current document for. Warn, don't block (O7): nothing here stops a route. Bounded, indexed queries only.
 */
const dayOf = (d: Date) => d.toISOString().slice(0, 10);
const plusDays = (iso: string, n: number) => new Date(Date.parse(`${iso}T00:00:00.000Z`) + n * 86_400_000);

export interface ExpiryItem {
  kind: "VEHICLE_DOCUMENT" | "LICENCE";
  id: string;
  /** Vehicle id (documents) or crew id (licences) — for the link. */
  ownerId: string;
  title: string;
  subject: string;
  expiresOn: string;
  state: ExpiryState;
  daysLeft: number;
}

export async function getTransportDashboard(ctx: AuthContext) {
  assertTransportRead(ctx);
  const today = todayInTimeZone(await getSchoolTimezone());
  const settings = await readTransportSettingsTx(prisma);
  const window = Math.max(...settings.alertDays);
  const horizon = plusDays(today, window);

  const [vehicles, crewActive, docs, licences, ineligible] = await Promise.all([
    prisma.transportVehicle.groupBy({ by: ["status"], where: { deletedAt: null }, _count: { _all: true } }),
    prisma.transportCrew.count({ where: { isActive: true } }),
    prisma.vehicleDocument.findMany({
      where: { supersededAt: null, deletedAt: null, expiresOn: { lte: horizon }, vehicle: { deletedAt: null, status: { not: "RETIRED" } } },
      orderBy: { expiresOn: "asc" },
      take: 200,
      select: { id: true, type: true, label: true, expiresOn: true, vehicle: { select: { id: true, label: true, registrationNo: true } } },
    }),
    prisma.transportCrew.findMany({
      where: { isActive: true, licenceExpiresOn: { lte: horizon } },
      orderBy: { licenceExpiresOn: "asc" },
      take: 200,
      select: { id: true, role: true, licenceExpiresOn: true, externalName: true, employee: { select: { fullName: true } } },
    }),
    // KI-114: active staff crew whose employee record is no longer ACTIVE + NON_TEACHING (left, removed, teaching).
    prisma.transportCrew.findMany({
      where: { isActive: true, employeeId: { not: null }, NOT: { employee: { is: { ...ELIGIBLE_TRANSPORT_CREW_EMPLOYEE } } } },
      orderBy: { createdAt: "asc" },
      take: 100,
      select: { id: true, role: true, employee: { select: { fullName: true } } },
    }),
  ]);

  const expiring: ExpiryItem[] = [
    ...docs.map((d) => {
      const e = expiryState(dayOf(d.expiresOn!), today, settings.alertDays);
      return { kind: "VEHICLE_DOCUMENT" as const, id: d.id, ownerId: d.vehicle.id, title: d.type === "OTHER" ? (d.label ?? "Other") : d.type, subject: `${d.vehicle.label} (${d.vehicle.registrationNo})`, expiresOn: dayOf(d.expiresOn!), state: e.state, daysLeft: e.daysLeft! };
    }),
    ...licences.map((c) => {
      const e = expiryState(dayOf(c.licenceExpiresOn!), today, settings.alertDays);
      return { kind: "LICENCE" as const, id: c.id, ownerId: c.id, title: "Driving licence", subject: c.employee?.fullName ?? c.externalName ?? "", expiresOn: dayOf(c.licenceExpiresOn!), state: e.state, daysLeft: e.daysLeft! };
    }),
  ].sort((a, b) => a.daysLeft - b.daysLeft);

  // Mandatory types (O7) without a current document, for vehicles that are not retired.
  let missing: { vehicleId: string; vehicle: string; types: string[] }[] = [];
  if (settings.mandatoryDocTypes.length > 0) {
    const running = await prisma.transportVehicle.findMany({
      where: { deletedAt: null, status: { not: "RETIRED" } },
      orderBy: { label: "asc" },
      take: 500,
      select: { id: true, label: true, registrationNo: true, documents: { where: { supersededAt: null, deletedAt: null, type: { in: settings.mandatoryDocTypes } }, select: { type: true } } },
    });
    missing = running
      .map((v) => ({ vehicleId: v.id, vehicle: `${v.label} (${v.registrationNo})`, types: settings.mandatoryDocTypes.filter((t) => !v.documents.some((d) => d.type === t)) }))
      .filter((v) => v.types.length > 0);
  }

  const count = (s: string) => vehicles.find((v) => v.status === s)?._count._all ?? 0;
  return {
    today,
    alertDays: settings.alertDays,
    mandatoryDocTypes: settings.mandatoryDocTypes,
    vehicles: { active: count("ACTIVE"), outOfService: count("OUT_OF_SERVICE"), retired: count("RETIRED") },
    crewActive,
    ineligibleCrew: ineligible.map((c) => ({ id: c.id, role: c.role, name: c.employee?.fullName ?? "" })),
    expiring,
    missing,
  };
}

/** School-local today and the alert days, for expiry badges on vehicle and crew pages. */
export async function transportExpiryContext(ctx: AuthContext) {
  assertTransportRead(ctx);
  const [tz, settings] = await Promise.all([getSchoolTimezone(), readTransportSettingsTx(prisma)]);
  return { today: todayInTimeZone(tz), alertDays: settings.alertDays, mandatoryDocTypes: settings.mandatoryDocTypes };
}

/** The settings page for a settings owner without transport.read (e.g. School Admin via settings.manage). */
export async function transportSettingsForEditor(ctx: AuthContext) {
  if (!canEditTransportSettings(ctx)) throw new ForbiddenError();
  const settings = await readTransportSettingsTx(prisma);
  return { today: "", alertDays: settings.alertDays, mandatoryDocTypes: settings.mandatoryDocTypes };
}
