"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireAuth } from "@/lib/auth/context";
import { formString, fromError, fromZod, type ActionState } from "@/lib/action-state";
import { ValidationError } from "@/lib/errors";
import { TABLE_LIMITS } from "@/lib/import/tabular";
import { enforce, RULES } from "@/lib/rate-limit";
import { confirmTransportImport, previewTransportImport } from "@/modules/transport/transport-import.service";

export interface TransportImportState extends ActionState {
  preview?: { fileName: string; sessionId: string; digest: string; canConfirm: boolean; plan: { fileProblem: string | null; problems: { row: number; message: string }[]; counts: { rows: number; allocations: number; skipped: number } } };
  imported?: { allocations: number; skipped: number; batches: number };
}

const idField = z.string().min(1).max(40).regex(/^[a-z0-9]+$/i, "Choose the session.");
const formSchema = z.object({ sessionId: idField, intent: z.enum(["check", "import"]), digest: z.union([z.literal(""), z.string().regex(/^[0-9a-f]{64}$/)]) }).strict();

/** Phase 7F-M3: transport allocations — "check" previews (no writes); "import" re-reads the same file in batches. */
export async function transportImportAction(_prev: TransportImportState, fd: FormData): Promise<TransportImportState> {
  const ctx = await requireAuth();
  const parsed = formSchema.safeParse({ sessionId: formString(fd, "sessionId"), intent: formString(fd, "intent") || "check", digest: formString(fd, "digest") });
  if (!parsed.success) return fromZod(parsed.error);
  const { sessionId, intent, digest } = parsed.data;
  try {
    await enforce(RULES.upload, ctx.userId);
    const files = fd.getAll("file").filter((v): v is File => typeof v !== "string");
    if (files.length !== 1 || files[0]!.size === 0) throw new ValidationError("Choose the filled-in .xlsx or .csv file.", [{ path: "file", message: "Choose a file." }]);
    if (files[0]!.size > TABLE_LIMITS.maxBytes) throw new ValidationError(`The file is larger than ${TABLE_LIMITS.maxBytes / 1024} KB.`, [{ path: "file", message: "Too large." }]);
    const file = { bytes: new Uint8Array(await files[0]!.arrayBuffer()), fileName: files[0]!.name.slice(0, 120) };
    if (intent === "check") {
      const r = await previewTransportImport(ctx, { sessionId, ...file });
      return { ok: true, preview: { fileName: file.fileName, sessionId, digest: r.digest, canConfirm: r.canConfirm, plan: r.plan } };
    }
    if (!digest) throw new ValidationError("Check the file before importing.");
    const imported = await confirmTransportImport(ctx, { sessionId, digest, ...file });
    revalidatePath("/erp/transport");
    return { ok: true, message: `Gave transport to ${imported.allocations} student(s); ${imported.skipped} already had transport.`, imported };
  } catch (e) {
    revalidatePath("/erp/transport");
    return fromError(e);
  }
}
