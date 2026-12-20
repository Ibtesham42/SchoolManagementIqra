import { ValidationError } from "@/lib/errors";
import { cmsUpload, field } from "@/lib/http/cms-upload";
import { singleFile } from "@/lib/http/upload";
import { DOCUMENT_MAX_BYTES } from "@/lib/storage/upload-limits";
import { downloadFieldsSchema } from "@/modules/cms/cms.schemas";
import { createDownload } from "@/modules/cms/cms-posts.service";

export const dynamic = "force-dynamic";

/** POST /api/v1/cms/downloads — a new DRAFT download with its PDF (Phase 8B-M2; PDF ≤ 10 MB, public only once published). */
export async function POST(request: Request) {
  return cmsUpload(request, "cms download", "/erp/website/downloads", async (ctx, form) => {
    const parsed = downloadFieldsSchema.safeParse({ title: field(form, "title"), description: field(form, "description") || undefined, category: field(form, "category") || undefined, publishAt: field(form, "publishAt"), expiresAt: field(form, "expiresAt") });
    if (!parsed.success) throw new ValidationError(parsed.error.issues[0]?.message ?? "Check the fields.");
    return createDownload(ctx, parsed.data, await singleFile(form, "file", DOCUMENT_MAX_BYTES));
  });
}
