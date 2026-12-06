import { getAuthContext } from "@/lib/auth/context";
import { ForbiddenError, NotFoundError, UnauthenticatedError } from "@/lib/errors";
import { jsonError, privateFileResponse } from "@/lib/http/file-response";
import { assertSameOrigin, assertUploadHeaders, parseMultipart, readBodyWithLimit, singleFile, UploadSlots } from "@/lib/http/upload";
import { errorStatus, TRANSPORT_UPLOAD_MESSAGES, uploadErrorCode, type UploadCode } from "@/lib/http/upload-errors";
import { enforce, RULES } from "@/lib/rate-limit";
import { DOCUMENT_MAX_BYTES, UPLOAD_REQUEST_MAX_BYTES } from "@/lib/storage/upload-limits";
import { addCrewLicenceScan, readCrewLicenceScan } from "@/modules/transport/crew.service";
import { canManageTransport } from "@/modules/transport/transport.policy";
import { PATH_ID } from "@/modules/transport/transport.schemas";

export const dynamic = "force-dynamic";

const slots = new UploadSlots(2);

/**
 * POST /api/v1/transport/crew/:id/licence — a driver's licence scan (Phase 7A-M2, O8; 10 MB; replaces the previous
 * scan). KI-048 pipeline; `transport.manage` ALL is checked before an upload slot or the body is taken.
 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const html = (request.headers.get("accept") ?? "").includes("text/html");
  const back = (code: UploadCode) => new Response(null, { status: 303, headers: { Location: `/erp/transport/crew/${id}?upload=${code}#licence` } });
  try {
    if (!PATH_ID.test(id)) throw new NotFoundError();
    assertSameOrigin(request.headers, process.env.APP_URL);
    const ctx = await getAuthContext();
    if (!ctx) throw new UnauthenticatedError();
    if (!canManageTransport(ctx)) throw new ForbiddenError();
    await enforce(RULES.upload, ctx.userId);
    assertUploadHeaders(request.headers, UPLOAD_REQUEST_MAX_BYTES);
    await slots.run(async () => {
      const form = await parseMultipart(await readBodyWithLimit(request.body, UPLOAD_REQUEST_MAX_BYTES), request.headers.get("content-type")!);
      await addCrewLicenceScan(ctx, id, await singleFile(form, "file", DOCUMENT_MAX_BYTES));
    });
    return html ? back("ok") : Response.json({ ok: true }, { status: 201 });
  } catch (e) {
    const code = uploadErrorCode(e);
    if (code === "failed") console.error("licence scan upload failed", e instanceof Error ? e.name : "unknown");
    if (html) return e instanceof UnauthenticatedError ? new Response(null, { status: 303, headers: { Location: "/login" } }) : PATH_ID.test(id) ? back(code) : new Response(null, { status: 303, headers: { Location: "/erp/transport/crew" } });
    return Response.json({ error: { code, message: TRANSPORT_UPLOAD_MESSAGES[code] } }, { status: errorStatus(e) });
  }
}

/** GET — the licence scan, `transport.manage` only (personal data, O8). Missing and forbidden both return 404. */
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!PATH_ID.test(id)) return jsonError(404, "NOT_FOUND", "Scan not found.");
  const ctx = await getAuthContext().catch(() => null);
  if (!ctx) return jsonError(401, "UNAUTHENTICATED", "Please sign in to continue.");
  try {
    return privateFileResponse(await readCrewLicenceScan(ctx, id));
  } catch (e) {
    if (e instanceof NotFoundError || e instanceof ForbiddenError) return jsonError(404, "NOT_FOUND", "Scan not found.");
    console.error("licence scan download failed", e instanceof Error ? e.name : "unknown");
    return jsonError(503, "INTERNAL", "Scan unavailable.");
  }
}
