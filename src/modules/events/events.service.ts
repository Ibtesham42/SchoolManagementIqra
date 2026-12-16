import { audit, type AuditActor } from "@/lib/audit";
import { prisma, type Tx } from "@/lib/db";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/errors";
import { todayInTimeZone } from "@/lib/format";
import type { AuthContext } from "@/lib/rbac/authorize";
import { activeStaffOptionsTx, lockStaffForRecordsTx, staffLabelsTx } from "@/modules/hr/hr.tx";
import { staffAccountsForEmployeesTx } from "@/modules/identity/permission-holders.tx";
import { deliverStaff } from "@/modules/notifications/notifications.staff";
import { readEventContextTx } from "@/modules/settings/settings.service";
import { assertEventsList, assertEventsManage, canListEvents, canManageEvents, ownEmployeeId } from "./events.policy";
import type { EventFields } from "./events.schemas";

/**
 * Phase 7E-M3 — internal (staff-only) events and duty rosters (O28, ADR-057). The family-visible academic calendar
 * and every portal read are untouched: nothing here is reachable from the portal (policy refuses portal accounts and no
 * portal page imports this module — source-scanned).
 * - Events belong to the current academic session (rule 8). Only SCHEDULED events change; CANCELLED is final.
 * - Duties: ACTIVE staff only, one per (event, employee); the holder's own account gets an in-app notice AFTER commit
 *   (personal `duty:` key, ADR-055), and `notified_at` records it. Cancelling notifies each holder once.
 * Lock order: event row FOR UPDATE → employee FOR SHARE (lockStaffForRecordsTx) → duty rows.
 */
const actorOf = (ctx: AuthContext): AuditActor => ({ userId: ctx.userId, label: ctx.username, ipHash: ctx.ipHash, requestId: ctx.requestId });
const d = (s: string) => new Date(`${s}T00:00:00.000Z`);
const iso = (x: Date) => x.toISOString().slice(0, 10);
const PAGE = 25;

async function lockEventTx(tx: Tx, id: string, version?: number) {
  await tx.$queryRaw`SELECT set_config('lock_timeout', '5s', true) AS lock_timeout`;
  const r = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM school_event WHERE id = ${id} FOR UPDATE`;
  if (!r[0]) throw new NotFoundError("Event not found.");
  const e = await tx.schoolEvent.findUniqueOrThrow({ where: { id }, select: { id: true, title: true, status: true, version: true, startsOn: true, endsOn: true } });
  if (version !== undefined && e.version !== version) throw new ConflictError("This event was changed by someone else. Reload and try again.");
  return e;
}

async function activeStaff(tx: Tx, employeeId: string | null, path: string) {
  if (!employeeId) return;
  const e = await lockStaffForRecordsTx(tx, employeeId);
  if (!e || e.employmentStatus !== "ACTIVE") throw new ValidationError("Choose a current staff member.", [{ path, message: "Not a current staff member." }]);
}

/** After commit: one in-app notice per duty holder with a usable account; marks notified_at for those delivered. */
async function notifyDuties(eventId: string, title: string, items: { employeeId: string; key: string; text: string }[]) {
  if (items.length === 0) return;
  const accounts = await staffAccountsForEmployeesTx(prisma, items.map((i) => i.employeeId));
  const drafts = items.flatMap((i) => {
    const userId = accounts.get(i.employeeId);
    return userId ? [{ userId, type: "event.duty" as const, title, body: i.text, link: `/erp/events/${eventId}`, dedupeKey: i.key }] : [];
  });
  if (drafts.length === 0) return;
  await deliverStaff(drafts);
  const delivered = items.filter((i) => accounts.has(i.employeeId)).map((i) => i.employeeId);
  await prisma.eventDuty.updateMany({ where: { eventId, employeeId: { in: delivered } }, data: { notifiedAt: new Date() } });
}

const when = (startsOn: string, endsOn: string, startTime: string | null) => `${startsOn}${endsOn !== startsOn ? ` to ${endsOn}` : ""}${startTime ? ` at ${startTime}` : ""}`;

// ───────────────────────────── Writes ─────────────────────────────

export async function createEvent(ctx: AuthContext, input: EventFields) {
  assertEventsManage(ctx);
  return prisma.$transaction(async (tx) => {
    const c = await readEventContextTx(tx);
    if (!c.currentSessionId) throw new ConflictError("Set the current academic session first.");
    if (input.endsOn < todayInTimeZone(c.timezone)) throw new ValidationError("The event is already over.", [{ path: "endsOn", message: "In the past." }]);
    await activeStaff(tx, input.inChargeEmployeeId, "inChargeEmployeeId");
    const e = await tx.schoolEvent.create({
      data: {
        academicSessionId: c.currentSessionId,
        title: input.title,
        kind: input.kind,
        startsOn: d(input.startsOn),
        endsOn: d(input.endsOn),
        startTime: input.startTime,
        endTime: input.endTime,
        venue: input.venue,
        details: input.details,
        inChargeEmployeeId: input.inChargeEmployeeId,
      },
      select: { id: true },
    });
    await audit(tx, actorOf(ctx), { action: "event.create", entityType: "SchoolEvent", entityId: e.id, after: { title: input.title, kind: input.kind, startsOn: input.startsOn, endsOn: input.endsOn, inChargeEmployeeId: input.inChargeEmployeeId } });
    return e;
  });
}

/** Edits a SCHEDULED event. Duty holders are not re-notified automatically (the event page always shows the latest). */
export async function updateEvent(ctx: AuthContext, input: EventFields & { id: string; version: number }) {
  assertEventsManage(ctx);
  await prisma.$transaction(async (tx) => {
    const e = await lockEventTx(tx, input.id, input.version);
    if (e.status !== "SCHEDULED") throw new ConflictError("A cancelled event can't be changed.");
    await activeStaff(tx, input.inChargeEmployeeId, "inChargeEmployeeId");
    await tx.schoolEvent.update({
      where: { id: e.id },
      data: {
        title: input.title,
        kind: input.kind,
        startsOn: d(input.startsOn),
        endsOn: d(input.endsOn),
        startTime: input.startTime,
        endTime: input.endTime,
        venue: input.venue,
        details: input.details,
        inChargeEmployeeId: input.inChargeEmployeeId,
        version: { increment: 1 },
      },
    });
    await audit(tx, actorOf(ctx), { action: "event.update", entityType: "SchoolEvent", entityId: e.id, before: { title: e.title, startsOn: iso(e.startsOn), endsOn: iso(e.endsOn) }, after: { title: input.title, startsOn: input.startsOn, endsOn: input.endsOn } });
  });
}

/** CANCELLED is final; every duty holder is told once (key per event + holder). */
export async function cancelEvent(ctx: AuthContext, input: { id: string; version: number; reason: string }) {
  assertEventsManage(ctx);
  const { title, holders } = await prisma.$transaction(async (tx) => {
    const e = await lockEventTx(tx, input.id, input.version);
    if (e.status === "CANCELLED") throw new ConflictError("This event is already cancelled.");
    await tx.schoolEvent.update({ where: { id: e.id }, data: { status: "CANCELLED", cancelledReason: input.reason, version: { increment: 1 } } });
    const duties = await tx.eventDuty.findMany({ where: { eventId: e.id }, select: { employeeId: true }, take: 500 });
    await audit(tx, actorOf(ctx), { action: "event.cancel", entityType: "SchoolEvent", entityId: e.id, after: { reason: input.reason, duties: duties.length } });
    return { title: e.title, holders: duties.map((x) => x.employeeId) };
  });
  await notifyDuties(
    input.id,
    `Cancelled: ${title}`,
    holders.map((employeeId) => ({ employeeId, key: `duty:${employeeId}:${input.id}:cancel`, text: "This event is cancelled; your duty is no longer needed." })),
  );
}

/** Adds or changes one staff member's duty on a SCHEDULED, not-yet-finished event; the holder is notified after commit. */
export async function assignDuty(ctx: AuthContext, input: { eventId: string; employeeId: string; duty: string }) {
  assertEventsManage(ctx);
  const r = await prisma.$transaction(async (tx) => {
    const e = await lockEventTx(tx, input.eventId);
    if (e.status !== "SCHEDULED") throw new ConflictError("Duties can't be given for a cancelled event.");
    const c = await readEventContextTx(tx);
    if (iso(e.endsOn) < todayInTimeZone(c.timezone)) throw new ConflictError("This event is already over.");
    await activeStaff(tx, input.employeeId, "employeeId");
    const before = await tx.eventDuty.findUnique({ where: { eventId_employeeId: { eventId: e.id, employeeId: input.employeeId } }, select: { duty: true } });
    if (before?.duty === input.duty) return null;
    const row = await tx.eventDuty.upsert({
      where: { eventId_employeeId: { eventId: e.id, employeeId: input.employeeId } },
      create: { eventId: e.id, employeeId: input.employeeId, duty: input.duty },
      update: { duty: input.duty, notifiedAt: null },
      select: { updatedAt: true },
    });
    await audit(tx, actorOf(ctx), { action: before ? "event.duty.change" : "event.duty.assign", entityType: "SchoolEvent", entityId: e.id, before: before ? { employeeId: input.employeeId, duty: before.duty } : undefined, after: { employeeId: input.employeeId, duty: input.duty } });
    return { title: e.title, when: when(iso(e.startsOn), iso(e.endsOn), null), stamp: row.updatedAt.getTime() };
  });
  if (!r) return { changed: false };
  await notifyDuties(input.eventId, `Duty: ${r.title}`, [{ employeeId: input.employeeId, key: `duty:${input.employeeId}:${input.eventId}:${r.stamp}`, text: `${input.duty} (${r.when}).` }]);
  return { changed: true };
}

export async function removeDuty(ctx: AuthContext, input: { eventId: string; employeeId: string }) {
  assertEventsManage(ctx);
  await prisma.$transaction(async (tx) => {
    const e = await lockEventTx(tx, input.eventId);
    if (e.status !== "SCHEDULED") throw new ConflictError("A cancelled event's duties stay as they were.");
    const del = await tx.eventDuty.deleteMany({ where: { eventId: e.id, employeeId: input.employeeId } });
    if (del.count === 0) throw new NotFoundError("Duty not found.");
    await audit(tx, actorOf(ctx), { action: "event.duty.remove", entityType: "SchoolEvent", entityId: e.id, before: { employeeId: input.employeeId } });
  });
}

// ───────────────────────────── Reads ─────────────────────────────

const EVENT_SELECT = { id: true, title: true, kind: true, startsOn: true, endsOn: true, startTime: true, endTime: true, venue: true, status: true, _count: { select: { duties: true } } } as const;

export async function listEvents(ctx: AuthContext, filter: { when: "upcoming" | "past"; page: number }) {
  assertEventsList(ctx);
  const c = await readEventContextTx(prisma);
  const today = d(todayInTimeZone(c.timezone));
  const where = filter.when === "upcoming" ? { endsOn: { gte: today } } : { endsOn: { lt: today } };
  const [total, rows] = await Promise.all([
    prisma.schoolEvent.count({ where }),
    prisma.schoolEvent.findMany({ where, orderBy: filter.when === "upcoming" ? [{ startsOn: "asc" }, { id: "asc" }] : [{ startsOn: "desc" }, { id: "desc" }], skip: (filter.page - 1) * PAGE, take: PAGE, select: EVENT_SELECT }),
  ]);
  return {
    total,
    page: filter.page,
    pageSize: PAGE,
    canManage: canManageEvents(ctx),
    rows: rows.map((e) => ({ id: e.id, title: e.title, kind: e.kind, startsOn: iso(e.startsOn), endsOn: iso(e.endsOn), startTime: e.startTime, venue: e.venue, status: e.status, duties: e._count.duties })),
  };
}

/** Listers see the whole roster; a duty holder (no list permission) sees the event and only their own duty. */
export async function getEvent(ctx: AuthContext, id: string) {
  const lister = canListEvents(ctx);
  const own = ownEmployeeId(ctx);
  if (!lister && !own) assertEventsList(ctx); // throws Forbidden
  const e = await prisma.schoolEvent.findUnique({
    where: { id },
    select: {
      id: true,
      title: true,
      kind: true,
      startsOn: true,
      endsOn: true,
      startTime: true,
      endTime: true,
      venue: true,
      details: true,
      status: true,
      cancelledReason: true,
      version: true,
      inChargeEmployeeId: true,
      academicSession: { select: { name: true } },
      duties: { where: lister ? {} : { employeeId: own! }, orderBy: { createdAt: "asc" }, take: 500, select: { employeeId: true, duty: true, notifiedAt: true } },
    },
  });
  if (!e || (!lister && e.duties.length === 0)) throw new NotFoundError("Event not found.");
  const labels = await staffLabelsTx(prisma, [...new Set([...e.duties.map((x) => x.employeeId), ...(e.inChargeEmployeeId ? [e.inChargeEmployeeId] : [])])]);
  const name = (x: string) => labels.get(x)?.fullName ?? "Staff";
  const manage = canManageEvents(ctx);
  const today = todayInTimeZone((await readEventContextTx(prisma)).timezone);
  return {
    id: e.id,
    title: e.title,
    kind: e.kind,
    startsOn: iso(e.startsOn),
    endsOn: iso(e.endsOn),
    startTime: e.startTime,
    endTime: e.endTime,
    venue: e.venue,
    details: e.details,
    status: e.status,
    cancelledReason: e.cancelledReason,
    version: e.version,
    session: e.academicSession.name,
    inChargeEmployeeId: e.inChargeEmployeeId,
    inCharge: e.inChargeEmployeeId ? name(e.inChargeEmployeeId) : null,
    duties: e.duties.map((x) => ({ employeeId: x.employeeId, name: name(x.employeeId), duty: x.duty, notified: !!x.notifiedAt, mine: x.employeeId === own })),
    canManage: manage && e.status === "SCHEDULED",
    canAssign: manage && e.status === "SCHEDULED" && iso(e.endsOn) >= today,
  };
}

/** "My duties": the signed-in staff member's duties on events not yet over (cancelled ones flagged). */
export async function myDuties(ctx: AuthContext) {
  const own = ownEmployeeId(ctx);
  if (!own) return [];
  const today = d(todayInTimeZone((await readEventContextTx(prisma)).timezone));
  const rows = await prisma.eventDuty.findMany({
    where: { employeeId: own, event: { endsOn: { gte: today } } },
    orderBy: { event: { startsOn: "asc" } },
    take: 20,
    select: { duty: true, event: { select: { id: true, title: true, startsOn: true, endsOn: true, startTime: true, venue: true, status: true } } },
  });
  return rows.map((r) => ({ eventId: r.event.id, title: r.event.title, duty: r.duty, when: when(iso(r.event.startsOn), iso(r.event.endsOn), r.event.startTime), venue: r.event.venue, cancelled: r.event.status === "CANCELLED" }));
}

/** The staff picker for event forms (active staff: id, name, code). event.manage. */
export async function eventStaffOptions(ctx: AuthContext) {
  assertEventsManage(ctx);
  return activeStaffOptionsTx(prisma);
}
