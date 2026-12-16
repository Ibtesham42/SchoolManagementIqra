"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireAuth } from "@/lib/auth/context";
import { formString, fromError, fromZod, type ActionState } from "@/lib/action-state";
import { ValidationError } from "@/lib/errors";
import { TABLE_LIMITS } from "@/lib/import/tabular";
import { enforce, RULES } from "@/lib/rate-limit";
import { confirmAssetImport, confirmOpeningStock, previewAssetImport, previewOpeningStock } from "@/modules/inventory/inventory-import.service";

export interface InventoryImportState extends ActionState {
  preview?: { fileName: string; digest: string; canConfirm: boolean; plan: { fileProblem: string | null; problems: { row: number; message: string }[]; counts: Record<string, number> } };
  imported?: Record<string, number | string | null>;
}

const formSchema = z.object({ kind: z.enum(["opening", "assets"]), intent: z.enum(["check", "import"]), digest: z.union([z.literal(""), z.string().regex(/^[0-9a-f]{64}$/)]) }).strict();

function oneFile(fd: FormData): { bytes: Promise<ArrayBuffer>; fileName: string } {
  const files = fd.getAll("file").filter((v): v is File => typeof v !== "string");
  if (files.length !== 1 || files[0]!.size === 0) throw new ValidationError("Choose the filled-in .xlsx or .csv file.", [{ path: "file", message: "Choose a file." }]);
  const file = files[0]!;
  if (file.size > TABLE_LIMITS.maxBytes) throw new ValidationError(`The file is larger than ${TABLE_LIMITS.maxBytes / 1024} KB.`, [{ path: "file", message: "Too large." }]);
  return { bytes: file.arrayBuffer(), fileName: file.name.slice(0, 120) };
}

/** Phase 7F-M3: opening stock or asset register — "check" previews (no writes); "import" re-reads the same file. */
export async function inventoryImportAction(_prev: InventoryImportState, fd: FormData): Promise<InventoryImportState> {
  const ctx = await requireAuth();
  const parsed = formSchema.safeParse({ kind: formString(fd, "kind"), intent: formString(fd, "intent") || "check", digest: formString(fd, "digest") });
  if (!parsed.success) return fromZod(parsed.error);
  const { kind, intent, digest } = parsed.data;
  try {
    await enforce(RULES.upload, ctx.userId);
    const f = oneFile(fd);
    const file = { bytes: new Uint8Array(await f.bytes), fileName: f.fileName };
    if (intent === "check") {
      const r = kind === "opening" ? await previewOpeningStock(ctx, file) : await previewAssetImport(ctx, file);
      return { ok: true, preview: { fileName: file.fileName, digest: r.digest, canConfirm: r.canConfirm, plan: r.plan } };
    }
    if (!digest) throw new ValidationError("Check the file before importing.");
    if (kind === "opening") {
      const imported = await confirmOpeningStock(ctx, { digest, ...file });
      revalidatePath("/erp/inventory");
      return { ok: true, message: `Opening stock recorded on ${imported.lines} line(s).`, imported };
    }
    const imported = await confirmAssetImport(ctx, { digest, ...file });
    revalidatePath("/erp/inventory");
    return { ok: true, message: `Registered ${imported.assets} asset(s).`, imported };
  } catch (e) {
    return fromError(e);
  }
}
