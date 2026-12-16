"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import type { z } from "zod";
import { requireAuth } from "@/lib/auth/context";
import { fromError, fromZod, rethrowIfNavigation, type ActionState } from "@/lib/action-state";
import type { AuthContext } from "@/lib/rbac/authorize";
import { assignDutySchema, cancelEventSchema, createEventSchema, removeDutySchema, updateEventSchema } from "@/modules/events/events.schemas";
import { assignDuty, cancelEvent, createEvent, removeDuty, updateEvent } from "@/modules/events/events.service";

/** Phase 7E-M3 event actions: requireAuth → Zod (.strict) → service → refresh. Form fields map 1:1 to schema keys. */
function fields(fd: FormData): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of fd.entries()) if (typeof v === "string" && !k.startsWith("$ACTION")) out[k] = v;
  return out;
}

async function run<S extends z.ZodType>(schema: S, fd: FormData, call: (ctx: AuthContext, data: z.output<S>) => Promise<string>): Promise<ActionState> {
  const ctx = await requireAuth();
  const parsed = schema.safeParse(fields(fd));
  if (!parsed.success) return fromZod(parsed.error);
  try {
    const message = await call(ctx, parsed.data);
    revalidatePath("/erp/events", "layout");
    return { ok: true, message };
  } catch (e) {
    rethrowIfNavigation(e);
    return fromError(e);
  }
}

type A = (prev: ActionState, fd: FormData) => Promise<ActionState>;

export const createEventAction: A = async (_p, fd) => {
  let id: string | null = null;
  const r = await run(createEventSchema, fd, async (c, d) => ((id = (await createEvent(c, d)).id), "Event added."));
  if (id) redirect(`/erp/events/${id}`);
  return r;
};
export const updateEventAction: A = async (_p, fd) => run(updateEventSchema, fd, async (c, d) => (await updateEvent(c, d), "Saved."));
export const cancelEventAction: A = async (_p, fd) => run(cancelEventSchema, fd, async (c, d) => (await cancelEvent(c, d), "Event cancelled. Duty holders were told."));
export const assignDutyAction: A = async (_p, fd) => run(assignDutySchema, fd, async (c, d) => ((await assignDuty(c, d)).changed ? "Duty saved. The staff member was told." : "No change."));
export const removeDutyAction: A = async (_p, fd) => run(removeDutySchema, fd, async (c, d) => (await removeDuty(c, d), "Duty removed."));
