"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireAuth } from "@/lib/auth/context";
import { formString, fromError, fromZod, type ActionState } from "@/lib/action-state";
import type { AuthContext } from "@/lib/rbac/authorize";
import { idField } from "@/modules/students/person.schemas";
import { endLeaverAllocations } from "@/modules/transport/allocations.service";
import { confirmRollover } from "@/modules/transport/rollover.service";
import { resyncStudentTransportCharges } from "@/modules/transport/transport-reports.service";
import { endLeaversSchema, rolloverSchema } from "@/modules/transport/transport.schemas";

/** Phase 7A-M5 transport actions: requireAuth → strict Zod → service → refresh. */
const refresh = () => {
  revalidatePath("/erp/transport", "layout");
  revalidatePath("/erp/students", "layout");
};

async function run<S extends z.ZodType>(schema: S, raw: unknown, call: (ctx: AuthContext, data: z.infer<S>) => Promise<string>): Promise<ActionState> {
  const ctx = await requireAuth();
  const parsed = schema.safeParse(raw);
  if (!parsed.success) return fromZod(parsed.error);
  try {
    const message = await call(ctx, parsed.data);
    refresh();
    return { ok: true, message };
  } catch (e) {
    return fromError(e);
  }
}
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

export async function confirmRolloverAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  return run(rolloverSchema, { fromSessionId: formString(fd, "fromSessionId"), toSessionId: formString(fd, "toSessionId"), startOn: formString(fd, "startOn") || null }, async (ctx, d) => {
    const r = await confirmRollover(ctx, d);
    return `${plural(r.copied, "student")} copied to the next session; ${plural(r.skipped, "student")} skipped (listed on the preview). Their next-session transport fees were added to invoices not issued yet.`;
  });
}

/** Ids and versions are posted as parallel `id` / `version` lists (one per leaver shown). */
export async function endLeaversAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const ids = fd.getAll("id").map(String);
  const versions = fd.getAll("version").map(String);
  return run(endLeaversSchema, { academicSessionId: formString(fd, "academicSessionId"), items: ids.map((id, i) => ({ id, version: versions[i] ?? "" })) }, async (ctx, d) => {
    const r = await endLeaverAllocations(ctx, d);
    return r.failed.length === 0 ? `Transport ended for ${plural(r.ended, "student")} on their leaving date.` : `Transport ended for ${plural(r.ended, "student")}. ${plural(r.failed.length, "student")} could not be ended — reload the page and try again.`;
  });
}

const resyncSchema = z.object({ studentId: idField, academicSessionId: idField }).strict();

export async function resyncChargesAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  return run(resyncSchema, { studentId: formString(fd, "studentId"), academicSessionId: formString(fd, "academicSessionId") }, async (ctx, d) => {
    const r = await resyncStudentTransportCharges(ctx, d);
    return r.created || r.removed ? `Fixed: ${plural(r.created, "charge")} added, ${plural(r.removed, "charge")} removed.` : "Nothing to fix — the charges already match.";
  });
}
