"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import type { z } from "zod";
import { assistantSettingsSchema } from "@/lib/ai/assistant-settings";
import { requireAuth } from "@/lib/auth/context";
import { formString, fromError, fromZod, type ActionState } from "@/lib/action-state";
import type { AuthContext } from "@/lib/rbac/authorize";
import { faqActiveSchema, faqFieldsSchema, knowledgeActiveSchema, knowledgeFieldsSchema, knowledgeRefSchema, updateFaqSchema, updateKnowledgeSchema } from "@/modules/assistant/assistant.schemas";
import {
  createFaq,
  createKnowledge,
  deleteFaq,
  deleteKnowledgeDraft,
  publishKnowledge,
  setFaqActive,
  setKnowledgeActive,
  unpublishKnowledge,
  updateFaq,
  updateKnowledge,
} from "@/modules/assistant/assistant.service";
import { updateAssistantSettings } from "@/modules/settings/settings.service";

/** Phase 9-M1 assistant screens: requireAuth → Zod → service (authorize + audit) → refresh. Redirects outside the try. */
const refresh = () => revalidatePath("/erp/assistant", "layout");
const s = formString;
const ref = (fd: FormData) => ({ id: s(fd, "id"), version: s(fd, "version") });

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

// ───────────────────────────── settings ─────────────────────────────

export async function updateAssistantSettingsAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const raw = { enabled: fd.get("enabled") === "on", greeting: s(fd, "greeting"), fallbackText: s(fd, "fallbackText"), personalText: s(fd, "personalText"), instructions: s(fd, "instructions") };
  return run(assistantSettingsSchema, raw, async (ctx, d) => {
    await updateAssistantSettings(ctx, d);
    return d.enabled ? "Saved. The assistant is on." : "Saved. The assistant is off.";
  });
}

// ───────────────────────────── knowledge ─────────────────────────────

export async function createKnowledgeAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const ctx = await requireAuth();
  const parsed = knowledgeFieldsSchema.safeParse({ title: s(fd, "title"), body: s(fd, "body") });
  if (!parsed.success) return fromZod(parsed.error);
  let id: string;
  try {
    id = (await createKnowledge(ctx, parsed.data)).id;
  } catch (e) {
    return fromError(e);
  }
  refresh();
  redirect(`/erp/assistant/knowledge/${encodeURIComponent(id)}?saved=1`);
}

export async function updateKnowledgeAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return run(updateKnowledgeSchema, { ...ref(fd), title: s(fd, "title"), body: s(fd, "body") }, async (ctx, d) => {
    await updateKnowledge(ctx, d);
    return "Saved.";
  });
}

export async function publishKnowledgeAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return run(knowledgeRefSchema, ref(fd), async (ctx, d) => {
    await publishKnowledge(ctx, d);
    return "Published. The assistant can use it now.";
  });
}

export async function unpublishKnowledgeAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return run(knowledgeRefSchema, ref(fd), async (ctx, d) => {
    await unpublishKnowledge(ctx, d);
    return "Moved back to draft. The assistant no longer uses it.";
  });
}

export async function setKnowledgeActiveAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return run(knowledgeActiveSchema, { ...ref(fd), isActive: s(fd, "isActive") }, async (ctx, d) => {
    await setKnowledgeActive(ctx, d);
    return d.isActive ? "Switched on." : "Switched off.";
  });
}

export async function deleteKnowledgeAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const ctx = await requireAuth();
  const parsed = knowledgeRefSchema.safeParse(ref(fd));
  if (!parsed.success) return fromZod(parsed.error);
  try {
    await deleteKnowledgeDraft(ctx, parsed.data);
  } catch (e) {
    return fromError(e);
  }
  refresh();
  redirect("/erp/assistant?deleted=1");
}

// ───────────────────────────── FAQs ─────────────────────────────

const faqFields = (fd: FormData) => ({ question: s(fd, "question"), answer: s(fd, "answer"), keywords: s(fd, "keywords"), sortOrder: s(fd, "sortOrder") || "0" });

export async function createFaqAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return run(faqFieldsSchema, faqFields(fd), async (ctx, d) => {
    await createFaq(ctx, { ...d, keywords: d.keywords.join(", ") });
    return "FAQ added.";
  });
}

export async function updateFaqAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return run(updateFaqSchema, { ...ref(fd), ...faqFields(fd) }, async (ctx, d) => {
    await updateFaq(ctx, { ...d, keywords: d.keywords.join(", ") });
    return "FAQ saved.";
  });
}

export async function setFaqActiveAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return run(faqActiveSchema, { ...ref(fd), isActive: s(fd, "isActive") }, async (ctx, d) => {
    await setFaqActive(ctx, d);
    return d.isActive ? "FAQ switched on." : "FAQ switched off.";
  });
}

export async function deleteFaqAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return run(knowledgeRefSchema, ref(fd), async (ctx, d) => {
    await deleteFaq(ctx, d);
    return "FAQ deleted.";
  });
}
