"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireAuth } from "@/lib/auth/context";
import { formString, fromError, fromZod, rethrowIfNavigation, type ActionState } from "@/lib/action-state";
import { enquiryAssignSchema, enquiryNoteSchema, enquiryStatusSchema } from "@/modules/enquiries/enquiries.schemas";
import { assignEnquiry, saveEnquiryNote, setEnquiryStatus } from "@/modules/enquiries/enquiries.service";

/** Phase 8C-M3 — enquiry inbox actions: Zod → service (authorize, lock, version, audit) → back to the enquiry with ?done=. */
const back = (id: string, done: string) => {
  revalidatePath("/erp/enquiries");
  redirect(`/erp/enquiries/${encodeURIComponent(id)}?done=${done}`);
};

export async function setEnquiryStatusAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const parsed = enquiryStatusSchema.safeParse({ id: formString(fd, "id"), version: formString(fd, "version"), status: formString(fd, "status") });
  if (!parsed.success) return fromZod(parsed.error);
  try {
    const r = await setEnquiryStatus(await requireAuth(), parsed.data);
    back(parsed.data.id, r.unchanged ? "unchanged" : `status-${parsed.data.status.toLowerCase()}`);
  } catch (e) {
    rethrowIfNavigation(e);
    return fromError(e);
  }
  return {};
}

export async function assignEnquiryAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const parsed = enquiryAssignSchema.safeParse({ id: formString(fd, "id"), version: formString(fd, "version"), assigneeId: formString(fd, "assigneeId") });
  if (!parsed.success) return fromZod(parsed.error);
  try {
    const r = await assignEnquiry(await requireAuth(), parsed.data);
    back(parsed.data.id, r.unchanged ? "unchanged" : parsed.data.assigneeId ? "assigned" : "unassigned");
  } catch (e) {
    rethrowIfNavigation(e);
    return fromError(e);
  }
  return {};
}

export async function saveEnquiryNoteAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const parsed = enquiryNoteSchema.safeParse({ id: formString(fd, "id"), version: formString(fd, "version"), note: formString(fd, "note") });
  if (!parsed.success) return fromZod(parsed.error);
  try {
    const r = await saveEnquiryNote(await requireAuth(), parsed.data);
    back(parsed.data.id, r.unchanged ? "unchanged" : "note");
  } catch (e) {
    rethrowIfNavigation(e);
    return fromError(e);
  }
  return {};
}
