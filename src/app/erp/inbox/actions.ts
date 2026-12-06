"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireAuth } from "@/lib/auth/context";
import { formString } from "@/lib/action-state";
import { NotFoundError } from "@/lib/errors";
import { markAllStaffNotificationsRead, openStaffNotification } from "@/modules/notifications/notifications.staff";

/**
 * Phase 7A-M3 — opening a staff notification is a POST (never a GET side effect): mark it read, then go to its page.
 * The service returns only an `/erp/` path; anything that isn't this user's visible row lands back on the inbox.
 */
export async function openStaffNotificationAction(fd: FormData): Promise<void> {
  const ctx = await requireAuth();
  const id = formString(fd, "id");
  let to = "/erp/inbox";
  if (/^[A-Za-z0-9_-]{1,64}$/.test(id)) {
    try {
      to = await openStaffNotification(ctx, id);
    } catch (e) {
      if (!(e instanceof NotFoundError)) throw e;
    }
  }
  revalidatePath("/erp", "layout");
  redirect(to);
}

export async function markAllStaffReadAction(): Promise<void> {
  const ctx = await requireAuth();
  await markAllStaffNotificationsRead(ctx);
  revalidatePath("/erp", "layout");
}
