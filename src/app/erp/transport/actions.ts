"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { requireAuth } from "@/lib/auth/context";
import { formString, fromError, fromZod, type ActionState } from "@/lib/action-state";
import type { AuthContext } from "@/lib/rbac/authorize";
import { transportSettingsFormSchema } from "@/modules/settings/settings.schemas";
import { updateTransportSettings } from "@/modules/settings/settings.service";
import { createCrew, setCrewActive, updateCrew } from "@/modules/transport/crew.service";
import { crewActiveSchema, createCrewSchema, createVehicleSchema, updateCrewSchema, updateVehicleSchema, vehicleStatusSchema } from "@/modules/transport/transport.schemas";
import { removeVehicleDocument } from "@/modules/transport/vehicle-documents.service";
import { createVehicle, removeVehicle, setVehicleStatus, updateVehicle } from "@/modules/transport/vehicles.service";

/** Phase 7A-M2 transport actions: requireAuth → Zod → service → refresh. Navigation (redirect) happens outside the try. */
const refresh = () => revalidatePath("/erp/transport", "layout");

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

const vehicleFields = (fd: FormData) => ({
  registrationNo: formString(fd, "registrationNo"),
  label: formString(fd, "label"),
  kind: formString(fd, "kind"),
  seatingCapacity: formString(fd, "seatingCapacity"),
  ownership: formString(fd, "ownership"),
  contractorName: formString(fd, "contractorName"),
});

export async function createVehicleAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const ctx = await requireAuth();
  const parsed = createVehicleSchema.safeParse(vehicleFields(fd));
  if (!parsed.success) return fromZod(parsed.error);
  let id: string;
  try {
    id = (await createVehicle(ctx, parsed.data)).id;
  } catch (e) {
    return fromError(e);
  }
  refresh();
  redirect(`/erp/transport/vehicles/${encodeURIComponent(id)}`);
}

export async function updateVehicleAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const ctx = await requireAuth();
  const parsed = updateVehicleSchema.safeParse({ id: formString(fd, "id"), version: formString(fd, "version"), ...vehicleFields(fd) });
  if (!parsed.success) return fromZod(parsed.error);
  try {
    await updateVehicle(ctx, parsed.data);
  } catch (e) {
    return fromError(e);
  }
  refresh();
  redirect(`/erp/transport/vehicles/${encodeURIComponent(parsed.data.id)}`);
}

export async function setVehicleStatusAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  return run(vehicleStatusSchema, { id: formString(fd, "id"), version: formString(fd, "version"), status: formString(fd, "status") }, async (ctx, d) => {
    await setVehicleStatus(ctx, d);
    return d.status === "RETIRED" ? "Vehicle retired." : d.status === "OUT_OF_SERVICE" ? "Vehicle marked out of service." : "Vehicle back in service.";
  });
}

const refSchema = z.object({ id: z.string().trim().min(1).max(64), version: z.coerce.number().int().min(1) }).strict();

export async function removeVehicleAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const ctx = await requireAuth();
  const parsed = refSchema.safeParse({ id: formString(fd, "id"), version: formString(fd, "version") });
  if (!parsed.success) return fromZod(parsed.error);
  try {
    await removeVehicle(ctx, parsed.data);
  } catch (e) {
    return fromError(e);
  }
  refresh();
  redirect("/erp/transport/vehicles");
}

const docRefSchema = z.object({ vehicleId: z.string().trim().min(1).max(64), documentId: z.string().trim().min(1).max(64) }).strict();
export async function removeVehicleDocumentAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  return run(docRefSchema, { vehicleId: formString(fd, "vehicleId"), documentId: formString(fd, "documentId") }, async (ctx, d) => {
    await removeVehicleDocument(ctx, d.vehicleId, d.documentId);
    return "Document removed.";
  });
}

const crewFields = (fd: FormData) => ({
  role: formString(fd, "role"),
  kind: formString(fd, "kind"),
  employeeId: formString(fd, "employeeId"),
  externalName: formString(fd, "externalName"),
  externalPhone: formString(fd, "externalPhone"),
  agency: formString(fd, "agency"),
  licenceNo: formString(fd, "licenceNo"),
  licenceExpiresOn: formString(fd, "licenceExpiresOn"),
});

export async function createCrewAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const ctx = await requireAuth();
  const parsed = createCrewSchema.safeParse(crewFields(fd));
  if (!parsed.success) return fromZod(parsed.error);
  let id: string;
  try {
    id = (await createCrew(ctx, parsed.data)).id;
  } catch (e) {
    return fromError(e);
  }
  refresh();
  redirect(`/erp/transport/crew/${encodeURIComponent(id)}`);
}

export async function updateCrewAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  return run(updateCrewSchema, { id: formString(fd, "id"), version: formString(fd, "version"), ...crewFields(fd) }, async (ctx, d) => {
    await updateCrew(ctx, d);
    return "Crew member saved.";
  });
}

export async function setCrewActiveAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  return run(crewActiveSchema, { id: formString(fd, "id"), version: formString(fd, "version"), isActive: formString(fd, "isActive") === "true" }, async (ctx, d) => {
    await setCrewActive(ctx, d);
    return d.isActive ? "Crew member active again." : "Crew member deactivated.";
  });
}

export async function updateTransportSettingsAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  return run(
    transportSettingsFormSchema,
    { mandatoryDocTypes: fd.getAll("mandatoryDocTypes").filter((v): v is string => typeof v === "string"), alertDays: formString(fd, "alertDays") },
    async (ctx, d) => {
      await updateTransportSettings(ctx, d);
      return "Transport settings saved.";
    },
  );
}
