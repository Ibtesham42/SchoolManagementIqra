import { prisma } from "@/lib/db";
import { todayInTimeZone } from "@/lib/format";
import { permissionHolderIdsTx } from "@/modules/identity/permission-holders.tx";
import { deliverStaff, markStaffAlertsSent, sentStaffAlertKeys } from "@/modules/notifications/notifications.staff";
import { getSchoolTimezone } from "@/modules/settings/settings.public";
import { maintenanceDueCountTx } from "./assets.service";
import { lowStockCountTx } from "./stock.service";

/**
 * Phase 7D — the daily inventory step (called by the cron route after cleanup; no user context, CRON_SECRET). Two
 * summaries per day, counts only, to staff holding `inventory.manage` at ALL: items at / below their reorder level
 * (`lowstock:<today>`) and asset maintenance due within 7 days or overdue (`assetmaint:<today>`). Deduped per day.
 */
export interface InventoryAlertResult {
  today: string;
  lowStock: number;
  maintenanceDue: number;
  created: number;
}

export async function runInventoryDailyAlerts(now = new Date()): Promise<InventoryAlertResult> {
  const today = todayInTimeZone(await getSchoolTimezone(), now);
  const inWeek = new Date(new Date(`${today}T00:00:00.000Z`).getTime() + 7 * 86_400_000).toISOString().slice(0, 10);
  const [lowStock, maintenanceDue] = [await lowStockCountTx(prisma), await maintenanceDueCountTx(prisma, inWeek)];
  const pending: { key: string; type: "inventory.low_stock" | "inventory.maintenance_due"; title: string; body: string; link: string }[] = [];
  if (lowStock > 0) pending.push({ key: `lowstock:${today}`, type: "inventory.low_stock", title: `${lowStock} stock item${lowStock === 1 ? " is" : "s are"} at or below the reorder level`, body: "Open the low-stock list to reorder.", link: "/erp/inventory/low-stock" });
  if (maintenanceDue > 0) pending.push({ key: `assetmaint:${today}`, type: "inventory.maintenance_due", title: `${maintenanceDue} asset maintenance${maintenanceDue === 1 ? " is" : "s are"} due this week or overdue`, body: "Open the maintenance list to plan them.", link: "/erp/inventory/maintenance" });
  if (pending.length === 0) return { today, lowStock, maintenanceDue, created: 0 };
  const sent = await sentStaffAlertKeys(pending.map((p) => p.key));
  const todo = pending.filter((p) => !sent.has(p.key));
  if (todo.length === 0) return { today, lowStock, maintenanceDue, created: 0 };
  const recipients = await permissionHolderIdsTx(prisma, "inventory.manage");
  const created = await deliverStaff(todo.flatMap((p) => recipients.map((userId) => ({ userId, type: p.type, title: p.title, body: p.body, link: p.link, dedupeKey: p.key }))));
  if (recipients.length) await markStaffAlertsSent(todo.map((p) => p.key));
  return { today, lowStock, maintenanceDue, created };
}
