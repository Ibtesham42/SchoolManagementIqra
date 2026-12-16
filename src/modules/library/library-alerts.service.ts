import { prisma } from "@/lib/db";
import { todayInTimeZone } from "@/lib/format";
import { permissionHolderIdsTx } from "@/modules/identity/permission-holders.tx";
import { deliverStaff, markStaffAlertsSent, sentStaffAlertKeys } from "@/modules/notifications/notifications.staff";
import { getSchoolTimezone } from "@/modules/settings/settings.public";

/**
 * Phase 7B-M5 — the daily library step (PHASE_7_PLAN §2.5), called by the daily cron route after the cleanup. No user
 * context (system job behind CRON_SECRET). One summary per day to every staff account holding `library.issue` at ALL
 * ("N books are overdue", link to the overdue list) — counts only, no borrower names in the body. Dedupe key
 * `liboverdue:<today>`; recorded in staff_alert_marker so a re-run the same day sends nothing. Nothing overdue → nothing.
 */
export interface LibraryAlertResult {
  today: string;
  overdue: number;
  recipients: number;
  created: number;
  alreadySent: boolean;
}

export async function runLibraryDailyAlerts(now = new Date()): Promise<LibraryAlertResult> {
  const today = todayInTimeZone(await getSchoolTimezone(), now);
  const overdue = await prisma.libraryLoan.count({ where: { returnedOn: null, dueOn: { lt: new Date(today) } } });
  const key = `liboverdue:${today}`;
  if (overdue === 0) return { today, overdue, recipients: 0, created: 0, alreadySent: false };
  if ((await sentStaffAlertKeys([key])).has(key)) return { today, overdue, recipients: 0, created: 0, alreadySent: true };
  const recipients = await permissionHolderIdsTx(prisma, "library.issue");
  const title = `${overdue} library book${overdue === 1 ? " is" : "s are"} overdue`;
  const created = await deliverStaff(recipients.map((userId) => ({ userId, type: "library.overdue" as const, title, body: "Open the overdue list to see who has them and since when.", link: "/erp/library/overdue", dedupeKey: key })));
  if (recipients.length) await markStaffAlertsSent([key]);
  return { today, overdue, recipients: recipients.length, created, alreadySent: false };
}
