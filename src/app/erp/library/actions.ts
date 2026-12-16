"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import type { z } from "zod";
import { requireAuth } from "@/lib/auth/context";
import { formString, fromError, fromZod, type ActionState } from "@/lib/action-state";
import { ValidationError } from "@/lib/errors";
import { TABLE_LIMITS } from "@/lib/import/tabular";
import { enforce, RULES } from "@/lib/rate-limit";
import type { AuthContext } from "@/lib/rbac/authorize";
import type { ImportPlan } from "@/modules/library/catalogue-import.rules";
import {
  addCopies,
  confirmCatalogueImport,
  createBook,
  createCategory,
  previewCatalogueImport,
  removeBook,
  renameCategory,
  setCategoryActive,
  setCopyStatus,
  updateBook,
  updateCopy,
} from "@/modules/library/catalogue.service";
import {
  addCopiesSchema,
  categoryActiveSchema,
  copyStatusSchema,
  createBookSchema,
  createCategorySchema,
  removeBookSchema,
  renameCategorySchema,
  updateBookSchema,
  updateCopySchema,
} from "@/modules/library/library.schemas";

/** Phase 7B-M2 library catalogue actions: requireAuth → Zod → service → refresh. Navigation happens outside the try. */
const refresh = () => revalidatePath("/erp/library", "layout");

async function run<S extends z.ZodType>(schema: S, raw: unknown, call: (ctx: AuthContext, data: z.output<S>) => Promise<string>): Promise<ActionState> {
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

// ─── Categories ──────────────────────────────────────────────────────────────────────────────────────────────────
export async function createCategoryAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  return run(createCategorySchema, { name: formString(fd, "name") }, async (ctx, d) => {
    await createCategory(ctx, d);
    return `Category “${d.name}” added.`;
  });
}
export async function renameCategoryAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  return run(renameCategorySchema, { id: formString(fd, "id"), version: formString(fd, "version"), name: formString(fd, "name") }, async (ctx, d) => {
    await renameCategory(ctx, d);
    return "Category renamed.";
  });
}
export async function setCategoryActiveAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  return run(categoryActiveSchema, { id: formString(fd, "id"), version: formString(fd, "version"), active: formString(fd, "active") }, async (ctx, d) => {
    await setCategoryActive(ctx, d);
    return d.active ? "Category is in use again." : "Category deactivated. Books keep it; new books can't use it.";
  });
}

// ─── Books ───────────────────────────────────────────────────────────────────────────────────────────────────────
const bookFields = (fd: FormData) => ({
  title: formString(fd, "title"),
  authors: formString(fd, "authors"),
  publisher: formString(fd, "publisher"),
  edition: formString(fd, "edition"),
  publishedYear: formString(fd, "publishedYear"),
  isbn: formString(fd, "isbn"),
  language: formString(fd, "language"),
  callNo: formString(fd, "callNo"),
  categoryId: formString(fd, "categoryId"),
});

export async function createBookAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const ctx = await requireAuth();
  const parsed = createBookSchema.safeParse(bookFields(fd));
  if (!parsed.success) return fromZod(parsed.error);
  let id: string;
  try {
    id = (await createBook(ctx, parsed.data)).id;
  } catch (e) {
    return fromError(e);
  }
  refresh();
  redirect(`/erp/library/books/${encodeURIComponent(id)}?added=1`);
}

export async function updateBookAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  return run(updateBookSchema, { id: formString(fd, "id"), version: formString(fd, "version"), ...bookFields(fd) }, async (ctx, d) => {
    await updateBook(ctx, d);
    return "Book saved.";
  });
}

export async function removeBookAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const ctx = await requireAuth();
  const parsed = removeBookSchema.safeParse({ id: formString(fd, "id"), version: formString(fd, "version") });
  if (!parsed.success) return fromZod(parsed.error);
  try {
    await removeBook(ctx, parsed.data);
  } catch (e) {
    return fromError(e);
  }
  refresh();
  redirect("/erp/library?removed=1");
}

// ─── Copies ──────────────────────────────────────────────────────────────────────────────────────────────────────
export async function addCopiesAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const raw = {
    bookId: formString(fd, "bookId"),
    accession: formString(fd, "accession"),
    count: formString(fd, "count"),
    accessionNos: formString(fd, "accessionNos"),
    acquiredOn: formString(fd, "acquiredOn"),
    source: formString(fd, "source"),
    price: formString(fd, "price"),
  };
  return run(addCopiesSchema, raw, async (ctx, d) => {
    const r = await addCopies(ctx, d);
    const n = r.accessionNos.length;
    return `${n} cop${n === 1 ? "y" : "ies"} added: ${r.accessionNos.length > 6 ? `${r.accessionNos[0]} … ${r.accessionNos.at(-1)}` : r.accessionNos.join(", ")}.`;
  });
}

export async function updateCopyAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const raw = { id: formString(fd, "id"), version: formString(fd, "version"), acquiredOn: formString(fd, "acquiredOn"), source: formString(fd, "source"), price: formString(fd, "price") };
  return run(updateCopySchema, raw, async (ctx, d) => {
    await updateCopy(ctx, d);
    return "Copy saved.";
  });
}

export async function setCopyStatusAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const raw = { id: formString(fd, "id"), version: formString(fd, "version"), status: formString(fd, "status"), reason: formString(fd, "reason") };
  return run(copyStatusSchema, raw, async (ctx, d) => {
    await setCopyStatus(ctx, d);
    return d.status === "WITHDRAWN" ? "Copy withdrawn." : "Copy is available again.";
  });
}

// ─── Legacy catalogue import ────────────────────────────────────────────────────────────────────────────────────
export interface CatalogueImportState extends ActionState {
  preview?: { plan: ImportPlan; canConfirm: boolean; fileName: string };
  imported?: { rows: number; newBooks: number; existingBooks: number; copies: number; generated: number; accessionFrom: string | null; accessionTo: string | null };
}

function oneFile(fd: FormData): { bytes: Promise<ArrayBuffer>; fileName: string } {
  const files = fd.getAll("file").filter((v): v is File => typeof v !== "string");
  if (files.length !== 1 || files[0]!.size === 0) throw new ValidationError("Choose the filled-in .xlsx or .csv file.", [{ path: "file", message: "Choose a file." }]);
  const file = files[0]!;
  if (file.size > TABLE_LIMITS.maxBytes) throw new ValidationError(`The file is larger than ${TABLE_LIMITS.maxBytes / 1024} KB.`, [{ path: "file", message: "Too large." }]);
  return { bytes: file.arrayBuffer(), fileName: file.name.slice(0, 120) };
}

/** "check" previews (writes nothing); "import" re-reads the same file and imports it in one transaction. */
export async function catalogueImportAction(_prev: CatalogueImportState, fd: FormData): Promise<CatalogueImportState> {
  const ctx = await requireAuth();
  const intent = formString(fd, "intent") === "import" ? "import" : "check";
  try {
    await enforce(RULES.upload, ctx.userId);
    const f = oneFile(fd);
    const file = { bytes: new Uint8Array(await f.bytes), fileName: f.fileName };
    if (intent === "check") {
      const r = await previewCatalogueImport(ctx, file);
      return { ok: true, preview: { plan: r.plan, canConfirm: r.canConfirm, fileName: file.fileName } };
    }
    const imported = await confirmCatalogueImport(ctx, file);
    refresh();
    return { ok: true, message: `Imported ${imported.copies} cop${imported.copies === 1 ? "y" : "ies"} (${imported.newBooks} new book${imported.newBooks === 1 ? "" : "s"}).`, imported };
  } catch (e) {
    return fromError(e);
  }
}
