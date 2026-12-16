import { getAuthContext } from "@/lib/auth/context";
import { ForbiddenError, UnauthenticatedError, ValidationError } from "@/lib/errors";
import { assertSameOrigin, assertUploadHeaders, parseMultipart, readBodyWithLimit, singleFile, UploadSlots } from "@/lib/http/upload";
import { errorStatus, SCHOOLDOC_UPLOAD_MESSAGES, uploadErrorCode, type UploadCode } from "@/lib/http/upload-errors";
import { enforce, RULES } from "@/lib/rate-limit";
import { DOCUMENT_MAX_BYTES, UPLOAD_REQUEST_MAX_BYTES } from "@/lib/storage/upload-limits";
import { canManageSchoolDocs } from "@/modules/schooldocs/schooldocs.policy";
import { schoolDocumentFieldsSchema } from "@/modules/schooldocs/schooldocs.schemas";
import { addSchoolDocument } from "@/modules/schooldocs/schooldocs.service";

export const dynamic = "force-dynamic";

/** At most 2 uploads processed at once per server instance (each holds ≤ 10 MB). */
const slots = new UploadSlots(2);
const FIELDS = ["category", "label", "title", "referenceNo", "authority", "issuedOn", "validFrom", "expiresOn", "confidential", "supersedesId"] as const;

/**
 * POST /api/v1/school-documents — school document upload / new version (Phase 7E-M2, O27; 10 MB). KI-048 pipeline:
 * same-origin → session → gate (`schooldoc.manage` ALL, BEFORE an upload slot or the body is taken) → rate limit →
 * headers → capped read with deadline → multipart → fields → service. Plain form posts get a 303 back to the register
 * with a fixed status code.
 */
export async function POST(request: Request) {
  const html = (request.headers.get("accept") ?? "").includes("text/html");
  const back = (code: UploadCode, id?: string) => new Response(null, { status: 303, headers: { Location: id && code === "ok" ? `/erp/school-documents/${id}?upload=ok` : `/erp/school-documents?upload=${code}` } });
  try {
    assertSameOrigin(request.headers, process.env.APP_URL);
    const ctx = await getAuthContext();
    if (!ctx) throw new UnauthenticatedError();
    if (!canManageSchoolDocs(ctx)) throw new ForbiddenError();
    await enforce(RULES.upload, ctx.userId);
    assertUploadHeaders(request.headers, UPLOAD_REQUEST_MAX_BYTES);
    const doc = await slots.run(async () => {
      const form = await parseMultipart(await readBodyWithLimit(request.body, UPLOAD_REQUEST_MAX_BYTES), request.headers.get("content-type")!);
      const raw: Record<string, string> = {};
      for (const k of FIELDS) {
        const v = form.get(k);
        raw[k] = typeof v === "string" ? v : "";
      }
      const fields = schoolDocumentFieldsSchema.safeParse(raw);
      if (!fields.success) throw new ValidationError("Check the category, title and dates.");
      return addSchoolDocument(ctx, fields.data, await singleFile(form, "file", DOCUMENT_MAX_BYTES));
    });
    return html ? back("ok", doc.id) : Response.json({ document: doc }, { status: 201 });
  } catch (e) {
    const code = uploadErrorCode(e);
    if (code === "failed") console.error("school document upload failed", e instanceof Error ? e.name : "unknown");
    if (html) return e instanceof UnauthenticatedError ? new Response(null, { status: 303, headers: { Location: "/login" } }) : back(code);
    return Response.json({ error: { code, message: SCHOOLDOC_UPLOAD_MESSAGES[code] } }, { status: errorStatus(e) });
  }
}
