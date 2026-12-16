"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import type { z } from "zod";
import { requireAuth } from "@/lib/auth/context";
import { formString, fromError, fromZod, rethrowIfNavigation, type ActionState } from "@/lib/action-state";
import type { AuthContext } from "@/lib/rbac/authorize";
import {
  cancelCertificateSchema,
  certificateRefSchema,
  certificateSettingsSchema,
  duplicateCertificateSchema,
  issueCertificateSchema,
  prepareCertificateSchema,
  startNumberSchema,
  updateDraftSchema,
} from "@/modules/certificates/certificates.schemas";
import {
  cancelCertificate,
  discardCertificateDraft,
  duplicateCertificate,
  finishIssuingCertificate,
  issueCertificate,
  prepareCertificate,
  setCertificateStartNumber,
  updateCertificateDraft,
  updateCertificateSettings,
} from "@/modules/certificates/certificates.service";

/** Phase 7C certificate actions: requireAuth → Zod → service → refresh. */
const refresh = () => revalidatePath("/erp/certificates", "layout");

async function run<S extends z.ZodType>(schema: S, raw: unknown, call: (ctx: AuthContext, data: z.output<S>) => Promise<string>): Promise<ActionState> {
  const ctx = await requireAuth();
  const parsed = schema.safeParse(raw);
  if (!parsed.success) return fromZod(parsed.error);
  try {
    const message = await call(ctx, parsed.data);
    refresh();
    return { ok: true, message };
  } catch (e) {
    rethrowIfNavigation(e);
    return fromError(e);
  }
}

/** Form fields named `f.<key>` → { key: value } (the service whitelists the keys per type). */
function enteredFields(fd: FormData): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of fd.entries()) if (k.startsWith("f.") && typeof v === "string") out[k.slice(2)] = v;
  return out;
}

export async function prepareAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  let id: string | null = null;
  const r = await run(prepareCertificateSchema, { studentId: formString(fd, "studentId"), type: formString(fd, "type"), fields: enteredFields(fd) }, async (ctx, d) => {
    id = (await prepareCertificate(ctx, d)).id;
    return "Draft saved.";
  });
  if (id) redirect(`/erp/certificates/${id}`);
  return r;
}

export async function updateDraftAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  return run(updateDraftSchema, { id: formString(fd, "id"), version: formString(fd, "version"), fields: enteredFields(fd) }, async (ctx, d) => {
    await updateCertificateDraft(ctx, d);
    return "Draft updated.";
  });
}

export async function discardAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  let done = false;
  const r = await run(certificateRefSchema, { id: formString(fd, "id"), version: formString(fd, "version") }, async (ctx, d) => {
    await discardCertificateDraft(ctx, d);
    done = true;
    return "Draft discarded.";
  });
  if (done) redirect("/erp/certificates");
  return r;
}

export async function issueAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  return run(issueCertificateSchema, { id: formString(fd, "id"), version: formString(fd, "version"), clearanceAck: formString(fd, "clearanceAck") }, async (ctx, d) => {
    const r = await issueCertificate(ctx, d);
    return `Issued as ${r.serialNo}. Download the PDF to print it.`;
  });
}

export async function finishAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  return run(certificateRefSchema, { id: formString(fd, "id"), version: formString(fd, "version") }, async (ctx, d) => `Issued as ${(await finishIssuingCertificate(ctx, d)).serialNo}.`);
}

export async function cancelAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  return run(cancelCertificateSchema, { id: formString(fd, "id"), version: formString(fd, "version"), reason: formString(fd, "reason") }, async (ctx, d) => {
    await cancelCertificate(ctx, d);
    return "Certificate cancelled. Its number stays used and the printed copy no longer verifies.";
  });
}

export async function duplicateAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  let id: string | null = null;
  const r = await run(duplicateCertificateSchema, { id: formString(fd, "id"), version: formString(fd, "version"), reason: formString(fd, "reason") }, async (ctx, d) => {
    id = (await duplicateCertificate(ctx, d)).id;
    return "Duplicate issued.";
  });
  if (id) redirect(`/erp/certificates/${id}`);
  return r;
}

export async function settingsAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  return run(
    certificateSettingsSchema,
    { certBonafide: formString(fd, "certBonafide"), certCharacter: formString(fd, "certCharacter"), certTransfer: formString(fd, "certTransfer"), tcRequiresClearance: formString(fd, "tcRequiresClearance") },
    async (ctx, d) => {
      await updateCertificateSettings(ctx, d);
      return "Numbering saved.";
    },
  );
}

export async function startNumberAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  return run(startNumberSchema, { type: formString(fd, "type"), next: formString(fd, "next") }, async (ctx, d) => {
    await setCertificateStartNumber(ctx, d);
    return `The next number will be ${d.next} (or higher).`;
  });
}
