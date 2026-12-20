import { NotFoundError, ValidationError } from "@/lib/errors";
import { cmsUpload, field } from "@/lib/http/cms-upload";
import { singleFile } from "@/lib/http/upload";
import { DOCUMENT_MAX_BYTES } from "@/lib/storage/upload-limits";
import { recordRefSchema } from "@/modules/cms/cms.schemas";
import { setPostCover } from "@/modules/cms/cms-posts.service";

export const dynamic = "force-dynamic";
const PATH_ID = /^[A-Za-z0-9]{10,64}$/;

/** POST /api/v1/cms/posts/:id/cover — add or replace a post's cover image (Phase 8B-M2; JPEG/PNG/WebP ≤ 10 MB → WebP). */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return cmsUpload(request, "cms post cover", PATH_ID.test(id) ? `/erp/website/posts/${encodeURIComponent(id)}` : "/erp/website/posts", async (ctx, form) => {
    if (!PATH_ID.test(id)) throw new NotFoundError();
    const ref = recordRefSchema.safeParse({ id, version: Number(field(form, "version")) });
    if (!ref.success) throw new ValidationError("Reload the page and try again.");
    await setPostCover(ctx, ref.data, await singleFile(form, "file", DOCUMENT_MAX_BYTES));
  });
}
