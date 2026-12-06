import { getAuthContext } from "@/lib/auth/context";
import { ForbiddenError, NotFoundError } from "@/lib/errors";
import { jsonError, privateFileResponse } from "@/lib/http/file-response";
import { PATH_ID } from "@/modules/transport/transport.schemas";
import { readVehicleDocument } from "@/modules/transport/vehicle-documents.service";

export const dynamic = "force-dynamic";

/**
 * GET /api/v1/transport/vehicles/:id/documents/:docId — owner-bound, audited download of a vehicle document (Phase
 * 7A-M2): `transport.read` at ALL (or manage / assign) + the file layer's purpose / owner check. Missing, other-vehicle
 * and forbidden documents all return 404. PDFs download as sandboxed attachments.
 */
export async function GET(_request: Request, { params }: { params: Promise<{ id: string; docId: string }> }) {
  const { id, docId } = await params;
  if (!PATH_ID.test(id) || !PATH_ID.test(docId)) return jsonError(404, "NOT_FOUND", "Document not found.");
  const ctx = await getAuthContext().catch(() => null);
  if (!ctx) return jsonError(401, "UNAUTHENTICATED", "Please sign in to continue.");
  try {
    return privateFileResponse(await readVehicleDocument(ctx, id, docId));
  } catch (e) {
    if (e instanceof NotFoundError || e instanceof ForbiddenError) return jsonError(404, "NOT_FOUND", "Document not found.");
    console.error("vehicle document download failed", e instanceof Error ? e.name : "unknown");
    return jsonError(503, "INTERNAL", "Document unavailable.");
  }
}
