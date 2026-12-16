"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireAuth } from "@/lib/auth/context";
import { formString, fromError, fromZod, type ActionState } from "@/lib/action-state";
import { ValidationError } from "@/lib/errors";
import { TABLE_LIMITS } from "@/lib/import/tabular";
import { enforce, RULES } from "@/lib/rate-limit";
import { closeImportWindow, confirmStudentImport, openImportWindow, previewStudentImport } from "@/modules/students/student-import.service";

export interface StudentImportState extends ActionState {
  preview?: Awaited<ReturnType<typeof previewStudentImport>> & { fileName: string };
  imported?: Awaited<ReturnType<typeof confirmStudentImport>>;
}

const formSchema = z
  .object({
    intent: z.enum(["check", "import"]),
    sessionId: z.string().trim().min(1, "Choose the academic session.").max(64),
    digest: z.union([z.literal(""), z.string().regex(/^[0-9a-f]{64}$/)]),
  })
  .strict();

function oneFile(fd: FormData): { bytes: Promise<ArrayBuffer>; fileName: string } {
  const files = fd.getAll("file").filter((v): v is File => typeof v !== "string");
  if (files.length !== 1 || files[0]!.size === 0) throw new ValidationError("Choose the filled-in .xlsx or .csv file.", [{ path: "file", message: "Choose a file." }]);
  const file = files[0]!;
  if (file.size > TABLE_LIMITS.maxBytes) throw new ValidationError(`The file is larger than ${TABLE_LIMITS.maxBytes / 1024} KB.`, [{ path: "file", message: "Too large." }]);
  return { bytes: file.arrayBuffer(), fileName: file.name.slice(0, 120) };
}

/** Phase 7F-M1: "check" previews (writes nothing); "import" re-reads the same file (digest compared) and imports it. */
export async function studentImportAction(_prev: StudentImportState, fd: FormData): Promise<StudentImportState> {
  const ctx = await requireAuth();
  const parsed = formSchema.safeParse({ intent: formString(fd, "intent") || "check", sessionId: formString(fd, "sessionId"), digest: formString(fd, "digest") });
  if (!parsed.success) return fromZod(parsed.error);
  try {
    await enforce(RULES.upload, ctx.userId);
    const f = oneFile(fd);
    const file = { bytes: new Uint8Array(await f.bytes), fileName: f.fileName };
    if (parsed.data.intent === "check") {
      const r = await previewStudentImport(ctx, { sessionId: parsed.data.sessionId, ...file });
      return { ok: true, preview: { ...r, fileName: file.fileName } };
    }
    if (!parsed.data.digest) throw new ValidationError("Check the file before importing.");
    const imported = await confirmStudentImport(ctx, { sessionId: parsed.data.sessionId, digest: parsed.data.digest, ...file });
    revalidatePath("/erp/students");
    return { ok: true, message: `Imported ${imported.students} student${imported.students === 1 ? "" : "s"}.`, imported };
  } catch (e) {
    return fromError(e);
  }
}

/** Super Admin: open the 30-minute student import window (owner decision 2026-12-15). Reason is required. */
export async function openImportWindowAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const ctx = await requireAuth();
  try {
    const w = await openImportWindow(ctx, { reason: formString(fd, "reason") });
    revalidatePath("/erp/students/import");
    return { ok: true, message: `Import window open until ${w.expiresAt.toISOString().slice(11, 16)} UTC. Another person must run the import.` };
  } catch (e) {
    return fromError(e);
  }
}

/** Super Admin: close the window now. */
export async function closeImportWindowAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const ctx = await requireAuth();
  try {
    await closeImportWindow(ctx, { id: formString(fd, "id") });
    revalidatePath("/erp/students/import");
    return { ok: true, message: "Import window closed." };
  } catch (e) {
    return fromError(e);
  }
}
