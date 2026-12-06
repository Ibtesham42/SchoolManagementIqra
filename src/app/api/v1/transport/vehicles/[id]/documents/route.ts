import { getAuthContext } from "@/lib/auth/context";
import { ForbiddenError, NotFoundError, UnauthenticatedError, ValidationError } from "@/lib/errors";
import { assertSameOrigin, assertUploadHeaders, parseMultipart, readBodyWithLimit, singleFile, UploadSlots } from "@/lib/http/upload";
import { errorStatus, TRANSPORT_UPLOAD_MESSAGES, uploadErrorCode, type UploadCode } from "@/lib/http/upload-errors";
import { enforce, RULES } from "@/lib/rate-limit";
import { DOCUMENT_MAX_BYTES, UPLOAD_REQUEST_MAX_BYTES } from "@/lib/storage/upload-limits";
import { canManageTransport } from "@/modules/transport/transport.policy";
import { PATH_ID, vehicleDocumentFieldsSchema } from "@/modules/transport/transport.schemas";
import { addVehicleDocument } from "@/modules/transport/vehicle-documents.service";

export const dynamic = "force-dynamic";

/** At most 2 uploads processed at once per server instance (each holds ≤ 10 MB). */
const slots = new UploadSlots(2);

/**
 * POST /api/v1/transport/vehicles/:id/documents — vehicle document upload (Phase 7A-M2, O7; 10 MB). KI-048 pipeline:
 * same-origin → session → gate (`transport.manage` ALL, BEFORE an upload slot or the body is taken) → rate limit →
 * headers → capped read with deadline → multipart → fields → service. Plain form posts (Accept: text/html) get a 303
 * back to the vehicle page with a fixed status code.
 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const html = (request.headers.get("accept") ?? "").includes("text/html");
  const back = (code: UploadCode) => new Response(null, { status: 303, headers: { Location: `/erp/transport/vehicles/${id}?upload=${code}#documents` } });
  try {
    if (!PATH_ID.test(id)) throw new NotFoundError();
    assertSameOrigin(request.headers, process.env.APP_URL);
    const ctx = await getAuthContext();
    if (!ctx) throw new UnauthenticatedError();
    if (!canManageTransport(ctx)) throw new ForbiddenError();
    await enforce(RULES.upload, ctx.userId);
    assertUploadHeaders(request.headers, UPLOAD_REQUEST_MAX_BYTES);
    const doc = await slots.run(async () => {
      const form = await parseMultipart(await readBodyWithLimit(request.body, UPLOAD_REQUEST_MAX_BYTES), request.headers.get("content-type")!);
      const str = (k: string) => {
        const v = form.get(k);
        return typeof v === "string" ? v : "";
      };
      const fields = vehicleDocumentFieldsSchema.safeParse({ type: str("type"), label: str("label"), number: str("number"), issuedOn: str("issuedOn"), expiresOn: str("expiresOn") });
      if (!fields.success) throw new ValidationError("Check the document type and dates.");
      return addVehicleDocument(ctx, id, fields.data, await singleFile(form, "file", DOCUMENT_MAX_BYTES));
    });
    return html ? back("ok") : Response.json({ document: doc }, { status: 201 });
  } catch (e) {
    const code = uploadErrorCode(e);
    if (code === "failed") console.error("vehicle document upload failed", e instanceof Error ? e.name : "unknown");
    if (html) return e instanceof UnauthenticatedError ? new Response(null, { status: 303, headers: { Location: "/login" } }) : PATH_ID.test(id) ? back(code) : new Response(null, { status: 303, headers: { Location: "/erp/transport/vehicles" } });
    return Response.json({ error: { code, message: TRANSPORT_UPLOAD_MESSAGES[code] } }, { status: errorStatus(e) });
  }
}
