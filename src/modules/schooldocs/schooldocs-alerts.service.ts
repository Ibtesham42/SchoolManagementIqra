import { prisma } from "@/lib/db";
import { todayInTimeZone } from "@/lib/format";
import { permissionHolderIdsTx } from "@/modules/identity/permission-holders.tx";
import { deliverStaff, markStaffAlertsSent, sentStaffAlertKeys } from "@/modules/notifications/notifications.staff";
import { getSchoolTimezone } from "@/modules/settings/settings.public";
import { schoolDocExpiryCountTx } from "./schooldocs.service";

/**
 * Phase 7E-M2 — the daily school-documents step (cron, no user context). One summary per day to `schooldoc.manage`
 * holders: CURRENT documents expired or expiring within 30 days (counts only — no titles, since some are confidential).
 * Key `schooldoc:<today>`; nothing due → nothing sent.
 */
export async function runSchoolDocsDailyAlerts(now = new Date()) {
  const today = todayInTimeZone(await getSchoolTimezone(), now);
  const limit = new Date(new Date(`${today}T00:00:00.000Z`).getTime() + 30 * 86_400_000).toISOString().slice(0, 10);
  const due = await schoolDocExpiryCountTx(prisma, limit);
  const key = `schooldoc:${today}`;
  if (due === 0) return { today, due, created: 0, alreadySent: false };
  if ((await sentStaffAlertKeys([key])).has(key)) return { today, due, created: 0, alreadySent: true };
  const recipients = await permissionHolderIdsTx(prisma, "schooldoc.manage");
  const title = `${due} school document${due === 1 ? " is" : "s are"} expired or expiring within 30 days`;
  const created = await deliverStaff(recipients.map((userId) => ({ userId, type: "schooldoc.expiry" as const, title, body: "Open the expiry list to plan renewals.", link: "/erp/school-documents/expiring", dedupeKey: key })));
  if (recipients.length) await markStaffAlertsSent([key]);
  return { today, due, created, alreadySent: false };
}
