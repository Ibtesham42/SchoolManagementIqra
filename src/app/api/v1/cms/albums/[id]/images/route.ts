import { NotFoundError, ValidationError } from "@/lib/errors";
import { cmsUpload, field } from "@/lib/http/cms-upload";
import { singleFile } from "@/lib/http/upload";
import { DOCUMENT_MAX_BYTES } from "@/lib/storage/upload-limits";
import { recordRefSchema } from "@/modules/cms/cms.schemas";
import { addAlbumImage } from "@/modules/cms/cms-gallery.service";

export const dynamic = "force-dynamic";
const PATH_ID = /^[A-Za-z0-9]{10,64}$/;

/** POST /api/v1/cms/albums/:id/images — one photo with its description (Phase 8B-M2; JPEG/PNG/WebP ≤ 10 MB → WebP). */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return cmsUpload(request, "cms album image", PATH_ID.test(id) ? `/erp/website/gallery/${encodeURIComponent(id)}` : "/erp/website/gallery", async (ctx, form) => {
    if (!PATH_ID.test(id)) throw new NotFoundError();
    const ref = recordRefSchema.safeParse({ id, version: Number(field(form, "version")) });
    if (!ref.success) throw new ValidationError("Reload the page and try again.");
    const altText = field(form, "altText").trim();
    const caption = field(form, "caption").trim();
    if (!altText || altText.length > 200 || caption.length > 200) throw new ValidationError("Describe the photo for screen readers (up to 200 characters).");
    return addAlbumImage(ctx, { ...ref.data, altText, caption: caption || undefined }, await singleFile(form, "file", DOCUMENT_MAX_BYTES));
  });
}
