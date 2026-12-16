"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireAuth } from "@/lib/auth/context";
import { fromError, fromZod, rethrowIfNavigation, type ActionState } from "@/lib/action-state";
import { removeSchoolDocumentSchema, schoolDocumentRefSchema } from "@/modules/schooldocs/schooldocs.schemas";
import { archiveSchoolDocument, removeSchoolDocument } from "@/modules/schooldocs/schooldocs.service";

/** Phase 7E-M2 — archive / remove (uploads go through the multipart route). requireAuth → Zod → service. */
export async function archiveSchoolDocumentAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const ctx = await requireAuth();
  const parsed = schoolDocumentRefSchema.safeParse({ id: fd.get("id"), version: fd.get("version") });
  if (!parsed.success) return fromZod(parsed.error);
  try {
    await archiveSchoolDocument(ctx, parsed.data);
  } catch (e) {
    rethrowIfNavigation(e);
    return fromError(e);
  }
  revalidatePath("/erp/school-documents", "layout");
  return { ok: true, message: "Archived." };
}

export async function removeSchoolDocumentAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const ctx = await requireAuth();
  const parsed = removeSchoolDocumentSchema.safeParse({ id: fd.get("id"), version: fd.get("version"), reason: fd.get("reason") });
  if (!parsed.success) return fromZod(parsed.error);
  try {
    await removeSchoolDocument(ctx, parsed.data);
  } catch (e) {
    rethrowIfNavigation(e);
    return fromError(e);
  }
  revalidatePath("/erp/school-documents", "layout");
  redirect("/erp/school-documents");
}
