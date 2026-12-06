import { requireAuth } from "@/lib/auth/context";
import { formatDateTime } from "@/lib/format";
import { getSchoolTimezone } from "@/modules/settings/settings.public";
import { listStaffNotifications } from "@/modules/notifications/notifications.staff";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { PageHeader } from "@/components/erp/page-header";
import { markAllStaffReadAction, openStaffNotificationAction } from "./actions";

export const metadata = { title: "Alerts" };

/** Phase 7A-M3 (O29) — this user's in-app staff alerts, newest first (kept 90 days; shown while still permitted). */
export default async function StaffInboxPage() {
  const ctx = await requireAuth();
  const [items, tz] = await Promise.all([listStaffNotifications(ctx), getSchoolTimezone()]);
  const unread = items.some((n) => !n.readAt);
  return (
    <div className="mx-auto grid max-w-3xl gap-4">
      <PageHeader title="Alerts" description="Reminders for your work, such as vehicle documents and driving licences that expire soon. Kept for 90 days." />
      {unread && (
        <form action={markAllStaffReadAction}>
          <Button type="submit" variant="outline" className="min-h-11">
            Mark all as read
          </Button>
        </form>
      )}
      {items.length === 0 ? (
        <p className="text-sm text-muted-foreground">No alerts.</p>
      ) : (
        <ul className="grid gap-2">
          {items.map((n) => (
            <li key={n.id}>
              <Card className="py-0">
                <CardContent className="p-0">
                  <form action={openStaffNotificationAction}>
                    <input type="hidden" name="id" value={n.id} />
                    <button type="submit" className="grid min-h-16 w-full gap-1 rounded-xl px-4 py-3 text-left hover:bg-muted">
                      <span className="flex flex-wrap items-center justify-between gap-2">
                        <span className={n.readAt ? "" : "font-semibold"}>{n.title}</span>
                        {!n.readAt && <Badge>New</Badge>}
                      </span>
                      <span className="text-sm">{n.body}</span>
                      <span className="text-xs text-muted-foreground">{formatDateTime(n.createdAt, tz)}</span>
                    </button>
                  </form>
                </CardContent>
              </Card>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
