"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { requireAuth } from "@/lib/auth/context";
import { formString, fromError, fromZod, type ActionState } from "@/lib/action-state";
import { formatIndianMoney } from "@/lib/money";
import type { AuthContext } from "@/lib/rbac/authorize";
import { changeAllocation, createAllocation, endAllocation } from "@/modules/transport/allocations.service";
import { createFareSlab, previewFareSlabChange, setFareSlabActive, updateFareSlab, type FareChangeSummary } from "@/modules/transport/fare-slabs.service";
import { createRoute, createStop, reorderStops, setRouteActive, setStopActive, updateRoute, updateStop } from "@/modules/transport/routes.service";
import {
  changeAllocationSchema,
  createAllocationSchema,
  createFareSlabSchema,
  createRouteSchema,
  createStopSchema,
  endAllocationSchema,
  fareSlabActiveSchema,
  reorderStopsSchema,
  routeActiveSchema,
  stopActiveSchema,
  updateFareSlabSchema,
  updateRouteSchema,
  updateStopSchema,
} from "@/modules/transport/transport.schemas";

/** Phase 7A-M4 transport actions: requireAuth → strict Zod → service → refresh. Redirects happen outside the try. */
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
const ref = (fd: FormData) => ({ id: formString(fd, "id"), version: formString(fd, "version") });
const money = (v: string) => formatIndianMoney(v);
const changeText = (s: FareChangeSummary) =>
  s.students === 0 ? "No student's charges change." : `${s.students} student${s.students === 1 ? "" : "s"}: ${s.chargesCreated} charge${s.chargesCreated === 1 ? "" : "s"} added (${money(s.amountAdded)}), ${s.chargesRemoved} removed (${money(s.amountRemoved)}). Issued invoices don't change.`;

// ── fare slabs ──
const slabFields = (fd: FormData) => ({ name: formString(fd, "name"), amount: formString(fd, "amount"), oneWayAmount: formString(fd, "oneWayAmount") });

export async function createFareSlabAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  return run(createFareSlabSchema, { academicSessionId: formString(fd, "academicSessionId"), ...slabFields(fd) }, async (ctx, d) => {
    await createFareSlab(ctx, d);
    return "Fare slab added.";
  });
}

/** O5: `intent=preview` runs the same re-sync without writing; `intent=apply` saves and re-prices. */
export async function updateFareSlabAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const preview = formString(fd, "intent") === "preview";
  return run(updateFareSlabSchema, { ...ref(fd), ...slabFields(fd) }, async (ctx, d) => (preview ? `Preview — ${changeText(await previewFareSlabChange(ctx, d))}` : `Saved. ${changeText(await updateFareSlab(ctx, d))}`));
}

export async function setFareSlabActiveAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  return run(fareSlabActiveSchema, { ...ref(fd), isActive: formString(fd, "isActive") === "true" }, async (ctx, d) => {
    await setFareSlabActive(ctx, d);
    return d.isActive ? "Slab active again." : "Slab deactivated.";
  });
}

// ── routes ──
const routeFields = (fd: FormData) => ({
  code: formString(fd, "code"),
  name: formString(fd, "name"),
  vehicleId: formString(fd, "vehicleId"),
  driverCrewId: formString(fd, "driverCrewId"),
  attendantCrewId: formString(fd, "attendantCrewId"),
  seatCap: formString(fd, "seatCap"),
});

export async function createRouteAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const ctx = await requireAuth();
  const parsed = createRouteSchema.safeParse({ academicSessionId: formString(fd, "academicSessionId"), ...routeFields(fd) });
  if (!parsed.success) return fromZod(parsed.error);
  let id: string;
  try {
    id = (await createRoute(ctx, parsed.data)).id;
  } catch (e) {
    return fromError(e);
  }
  refresh();
  redirect(`/erp/transport/routes/${encodeURIComponent(id)}`);
}

export async function updateRouteAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  return run(updateRouteSchema, { ...ref(fd), ...routeFields(fd) }, async (ctx, d) => {
    await updateRoute(ctx, d);
    return "Route saved.";
  });
}

export async function setRouteActiveAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  return run(routeActiveSchema, { ...ref(fd), isActive: formString(fd, "isActive") === "true" }, async (ctx, d) => {
    await setRouteActive(ctx, d);
    return d.isActive ? "Route active again." : "Route deactivated.";
  });
}

// ── stops ──
const stopFields = (fd: FormData) => ({ name: formString(fd, "name"), pickupTime: formString(fd, "pickupTime"), dropTime: formString(fd, "dropTime"), fareSlabId: formString(fd, "fareSlabId") });

export async function createStopAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  return run(createStopSchema, { routeId: formString(fd, "routeId"), ...stopFields(fd) }, async (ctx, d) => {
    await createStop(ctx, d);
    return "Stop added.";
  });
}

export async function updateStopAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  return run(updateStopSchema, { ...ref(fd), ...stopFields(fd) }, async (ctx, d) => {
    const r = await updateStop(ctx, d);
    return r.studentsResynced ? `Stop saved. Transport charges re-priced for ${r.studentsResynced} student${r.studentsResynced === 1 ? "" : "s"}.` : "Stop saved.";
  });
}

export async function setStopActiveAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  return run(stopActiveSchema, { ...ref(fd), isActive: formString(fd, "isActive") === "true" }, async (ctx, d) => {
    await setStopActive(ctx, d);
    return d.isActive ? "Stop active again." : "Stop deactivated.";
  });
}

export async function reorderStopsAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const stopIds = fd.getAll("stopIds").filter((v): v is string => typeof v === "string");
  return run(reorderStopsSchema, { routeId: formString(fd, "routeId"), version: formString(fd, "version"), stopIds }, async (ctx, d) => {
    await reorderStops(ctx, d);
    return "Stops reordered.";
  });
}

// ── allocations ──
const chargesText = (c: { created: number; removed: number }) => (c.created || c.removed ? ` Transport charges: ${c.created} added, ${c.removed} removed.` : "");

/**
 * 7A-M6: on success the allocate form is replaced by the change / end controls (the student now has transport), which
 * would unmount its own success message. So go back to the same search with a fixed result code and the charge counts
 * (integers only — no text from the URL is shown); the page announces it in a role="status" message.
 */
export async function createAllocationAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  let charges = { created: 0, removed: 0 };
  const state = await run(
    createAllocationSchema,
    { studentId: formString(fd, "studentId"), academicSessionId: formString(fd, "academicSessionId"), routeId: formString(fd, "routeId"), stopId: formString(fd, "stopId"), mode: formString(fd, "mode"), startOn: formString(fd, "startOn") },
    async (ctx, d) => {
      charges = (await createAllocation(ctx, d)).charges;
      return `Transport allocated.${chargesText(charges)}`;
    },
  );
  if (!state.ok) return state;
  const back = new URLSearchParams({ session: formString(fd, "academicSessionId"), q: formString(fd, "q").slice(0, 100), done: "allocated", added: String(charges.created), removed: String(charges.removed) });
  redirect(`/erp/transport/allocations?${back.toString()}`); // fixed path: never an open redirect
}

export async function changeAllocationAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  return run(changeAllocationSchema, { ...ref(fd), routeId: formString(fd, "routeId"), stopId: formString(fd, "stopId"), mode: formString(fd, "mode"), changeOn: formString(fd, "changeOn") }, async (ctx, d) => `Transport changed.${chargesText((await changeAllocation(ctx, d)).charges)}`);
}

export async function endAllocationAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  return run(endAllocationSchema, { ...ref(fd), endOn: formString(fd, "endOn"), reason: formString(fd, "reason") }, async (ctx, d) => `Transport ended.${chargesText((await endAllocation(ctx, d)).charges)}`);
}
