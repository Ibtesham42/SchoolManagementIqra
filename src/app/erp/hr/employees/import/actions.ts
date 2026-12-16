"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireAuth } from "@/lib/auth/context";
import { formString, fromError, fromZod, type ActionState } from "@/lib/action-state";
import { ValidationError } from "@/lib/errors";
import { TABLE_LIMITS } from "@/lib/import/tabular";
import { enforce, RULES } from "@/lib/rate-limit";
import { confirmEmployeeImport, previewEmployeeImport } from "@/modules/hr/employee-import.service";

export interface EmployeeImportState extends ActionState {
  preview?: Awaited<ReturnType<typeof previewEmployeeImport>> & { fileName: string };
  imported?: Awaited<ReturnType<typeof confirmEmployeeImport>>;
}

const formSchema = z.object({ intent: z.enum(["check", "import"]), digest: z.union([z.literal(""), z.string().regex(/^[0-9a-f]{64}$/)]) }).strict();

function oneFile(fd: FormData): { bytes: Promise<ArrayBuffer>; fileName: string } {
  const files = fd.getAll("file").filter((v): v is File => typeof v !== "string");
  if (files.length !== 1 || files[0]!.size === 0) throw new ValidationError("Choose the filled-in .xlsx or .csv file.", [{ path: "file", message: "Choose a file." }]);
  const file = files[0]!;
  if (file.size > TABLE_LIMITS.maxBytes) throw new ValidationError(`The file is larger than ${TABLE_LIMITS.maxBytes / 1024} KB.`, [{ path: "file", message: "Too large." }]);
  return { bytes: file.arrayBuffer(), fileName: file.name.slice(0, 120) };
}

/** Phase 7F-M2: "check" previews (writes nothing); "import" re-reads the same file (digest compared) and imports it. */
export async function employeeImportAction(_prev: EmployeeImportState, fd: FormData): Promise<EmployeeImportState> {
  const ctx = await requireAuth();
  const parsed = formSchema.safeParse({ intent: formString(fd, "intent") || "check", digest: formString(fd, "digest") });
  if (!parsed.success) return fromZod(parsed.error);
  try {
    await enforce(RULES.upload, ctx.userId);
    const f = oneFile(fd);
    const file = { bytes: new Uint8Array(await f.bytes), fileName: f.fileName };
    if (parsed.data.intent === "check") return { ok: true, preview: { ...(await previewEmployeeImport(ctx, file)), fileName: file.fileName } };
    if (!parsed.data.digest) throw new ValidationError("Check the file before importing.");
    const imported = await confirmEmployeeImport(ctx, { digest: parsed.data.digest, ...file });
    revalidatePath("/erp/hr/employees");
    return { ok: true, message: `Imported ${imported.employees} staff member${imported.employees === 1 ? "" : "s"}.`, imported };
  } catch (e) {
    return fromError(e);
  }
}
