import { prisma } from "@/lib/db";
import { formatDateOnly, todayInTimeZone } from "@/lib/format";
import { permissionHolderIdsTx } from "@/modules/identity/permission-holders.tx";
import { deliverStaff, markStaffAlertsSent, sentStaffAlertKeys, type StaffNotificationDraft } from "@/modules/notifications/notifications.staff";
import { MAX_PER_CALL } from "@/modules/notifications/notifications.service";
import { getSchoolTimezone } from "@/modules/settings/settings.public";
import { readTransportSettingsTx } from "@/modules/settings/settings.service";
import { daysBetween, reachedThreshold } from "./transport-rules";

/**
 * Phase 7A-M3 — the daily transport alerts step (PHASE_7_PLAN.md §2.5, O7, O29), called by the daily cron route after
 * the cleanup. No user context: a system job, triggered only through the CRON_SECRET-protected route.
 *
 * - Current documents of vehicles that are not retired, and active crew licences, whose expiry is within the largest
 *   alert window (or past). Upcoming and already-expired items are read separately (review 7A-M3 L2: years of stale,
 *   never-renewed items can't crowd out a document reaching its 30-day mark) — four indexed queries, each take ≤ 500;
 *   a full window is reported as `truncated`.
 * - Delivered per recipient (review 7A-M3 M1): the per-call cap applies to one user's drafts (≤ 2,000), so no holder is
 *   silently skipped however many items and holders there are, and no recipients × items array is built at once.
 * - One alert per document / licence per threshold reached (default 30 / 7 / 0 days, from settings): dedupe key
 *   `vehdoc:<documentId>:<threshold>` and `crewlic:<crewId>:<expiresOn>:<threshold>` (a renewed licence on the same
 *   crew row starts a new cycle). Re-runs on the same day — or later at the same threshold — insert nothing.
 * - KI-115 (owner decision 2026-12-06): a stage is alerted once for good, not again when its notification row is
 *   removed by the 90-day retention. Keys already in `staff_alert_marker` are skipped; new keys are delivered, then
 *   recorded. With no recipient at all nothing is recorded, so the first holder still gets the alert later. A holder
 *   who gains access after a stage was sent sees the item on the transport dashboard, not as an alert.
 * - Recipients: staff accounts holding `transport.read` at ALL (the same permission the inbox re-checks at read time).
 * - Bodies name the vehicle or the crew member and the date only — never a document or licence number. Warn only (O7).
 */
const TAKE = 500;
const DOC_LABEL: Record<string, string> = { RC: "Registration certificate", INSURANCE: "Insurance", FITNESS: "Fitness certificate", PERMIT: "Permit", PUC: "Pollution certificate", ROAD_TAX: "Road tax" };
const dayOf = (d: Date) => d.toISOString().slice(0, 10);
const when = (daysLeft: number) => (daysLeft < 0 ? "has expired" : daysLeft === 0 ? "expires today" : `expires in ${daysLeft} day${daysLeft === 1 ? "" : "s"}`);

export interface TransportAlertResult {
  today: string;
  documentsDue: number;
  licencesDue: number;
  recipients: number;
  created: number;
  /** Stages skipped because they were sent before (KI-115 markers). */
  alreadySent: number;
  /** A query window was full (500): some items may wait for a later run. Logged by the cron route. */
  truncated: boolean;
}

export async function runTransportDailyAlerts(now = new Date()): Promise<TransportAlertResult> {
  const today = todayInTimeZone(await getSchoolTimezone(), now);
  const settings = await readTransportSettingsTx(prisma);
  const window = settings.alertDays.length ? Math.max(...settings.alertDays) : 0;
  const horizon = new Date(Date.parse(`${today}T00:00:00.000Z`) + window * 86_400_000);

  const start = new Date(`${today}T00:00:00.000Z`);
  const docWhere = { supersededAt: null, deletedAt: null, vehicle: { deletedAt: null, status: { not: "RETIRED" as const } } };
  const docSelect = { id: true, type: true, label: true, expiresOn: true, vehicle: { select: { id: true, label: true } } } as const;
  const crewSelect = { id: true, licenceExpiresOn: true, externalName: true, employee: { select: { fullName: true } } } as const;
  const [docsUpcoming, docsExpired, crewUpcoming, crewExpired] = await Promise.all([
    prisma.vehicleDocument.findMany({ where: { ...docWhere, expiresOn: { gte: start, lte: horizon } }, orderBy: { expiresOn: "asc" }, take: TAKE, select: docSelect }),
    prisma.vehicleDocument.findMany({ where: { ...docWhere, expiresOn: { lt: start } }, orderBy: { expiresOn: "desc" }, take: TAKE, select: docSelect }),
    prisma.transportCrew.findMany({ where: { isActive: true, licenceExpiresOn: { gte: start, lte: horizon } }, orderBy: { licenceExpiresOn: "asc" }, take: TAKE, select: crewSelect }),
    prisma.transportCrew.findMany({ where: { isActive: true, licenceExpiresOn: { lt: start } }, orderBy: { licenceExpiresOn: "desc" }, take: TAKE, select: crewSelect }),
  ]);
  const docs = [...docsUpcoming, ...docsExpired];
  const licences = [...crewUpcoming, ...crewExpired];
  const truncated = [docsUpcoming, docsExpired, crewUpcoming, crewExpired].some((a) => a.length === TAKE);

  type Item = { key: string; type: StaffNotificationDraft["type"]; title: string; body: string; link: string };
  const items: Item[] = [];
  for (const d of docs) {
    const expires = dayOf(d.expiresOn!);
    const left = daysBetween(today, expires);
    const t = reachedThreshold(left, settings.alertDays);
    if (t === null) continue;
    const name = d.type === "OTHER" ? (d.label ?? "Document") : (DOC_LABEL[d.type] ?? d.type);
    items.push({
      key: `vehdoc:${d.id}:${t}`,
      type: "transport.document_expiry",
      title: `${d.vehicle.label}: ${name} ${when(left)}`,
      body: `${name} of ${d.vehicle.label} is valid until ${formatDateOnly(d.expiresOn!)}. Upload the renewed document on the vehicle page.`,
      link: `/erp/transport/vehicles/${d.vehicle.id}#documents`,
    });
  }
  for (const c of licences) {
    const expires = dayOf(c.licenceExpiresOn!);
    const left = daysBetween(today, expires);
    const t = reachedThreshold(left, settings.alertDays);
    if (t === null) continue;
    const who = c.employee?.fullName ?? c.externalName ?? "A driver";
    items.push({
      key: `crewlic:${c.id}:${expires}:${t}`,
      type: "transport.licence_expiry",
      title: `Driving licence ${when(left)}: ${who}`,
      body: `${who}'s driving licence is valid until ${formatDateOnly(c.licenceExpiresOn!)}. Record the renewed licence on the crew page.`,
      link: `/erp/transport/crew/${c.id}`,
    });
  }

  const sent = items.length ? await sentStaffAlertKeys(items.map((i) => i.key)) : new Set<string>();
  const fresh = items.filter((i) => !sent.has(i.key));
  const recipients = fresh.length ? await permissionHolderIdsTx(prisma, "transport.read") : [];
  // 7A-M6 (KI-116): as many recipients per call as fit under deliverStaff's per-call cap (it truncates beyond it), so the
  // run costs a few round trips instead of two per recipient (that grew with the staff count; ~100 ms each on Neon).
  let created = 0;
  const perCall = Math.max(1, Math.floor(MAX_PER_CALL / Math.max(1, fresh.length)));
  for (let r = 0; r < recipients.length; r += perCall) {
    created += await deliverStaff(recipients.slice(r, r + perCall).flatMap((userId) => fresh.map((i): StaffNotificationDraft => ({ userId, type: i.type, title: i.title, body: i.body, link: i.link, dedupeKey: i.key }))));
  }
  if (recipients.length) await markStaffAlertsSent(fresh.map((i) => i.key));
  return { today, documentsDue: docs.length, licencesDue: licences.length, recipients: recipients.length, created, alreadySent: sent.size, truncated };
}
