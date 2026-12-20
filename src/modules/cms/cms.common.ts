import type { AuditActor } from "@/lib/audit";
import { prisma, type Tx } from "@/lib/db";
import { isTransactionBusy } from "@/lib/db-errors";
import { ConflictError, ForbiddenError, ServiceBusyError } from "@/lib/errors";
import { hasPermission, type AuthContext } from "@/lib/rbac/authorize";
import { localDateTimeToUtc } from "@/lib/zoned-time";
import { ValidationError } from "@/lib/errors";

/** Phase 8B — helpers shared by the CMS services (not exported outside modules/cms). */
export type CmsPermission = "cms.read" | "cms.edit" | "cms.publish";

export const actorOf = (ctx: AuthContext): AuditActor => ({ userId: ctx.userId, label: ctx.username, ipHash: ctx.ipHash, requestId: ctx.requestId });

export function need(ctx: AuthContext, ...permissions: CmsPermission[]): void {
  if (ctx.portal || !permissions.every((p) => hasPermission(ctx, p))) throw new ForbiddenError();
}

/** One transaction with a 5 s lock timeout; a busy database becomes ServiceBusyError. */
export async function write<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
  try {
    return await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT set_config('lock_timeout', '5s', true) AS lock_timeout`;
      return fn(tx);
    });
  } catch (e) {
    if (isTransactionBusy(e)) throw new ServiceBusyError();
    throw e;
  }
}

export function assertVersion(actual: number, expected: number, what: string): void {
  if (actual !== expected) throw new ConflictError(`This ${what} was changed by someone else. Reload it and try again.`);
}

/** "YYYY-MM-DDTHH:mm" (school time) → instant; "" / undefined → null. */
export function schoolInstant(value: string | undefined, timeZone: string, field: string): Date | null {
  if (!value) return null;
  const d = localDateTimeToUtc(value, timeZone);
  if (!d) throw new ValidationError(`Enter a valid ${field}.`);
  return d;
}

/** Empty optional text → null. */
export const orNull = (v: string | undefined | null): string | null => (v && v.trim() ? v.trim() : null);
