import { getAuthContext } from "@/lib/auth/context";
import { ForbiddenError, NotFoundError } from "@/lib/errors";
import { jsonError, privateFileResponse } from "@/lib/http/file-response";
import { SCHOOLDOC_PATH_ID } from "@/modules/schooldocs/schooldocs.schemas";
import { readSchoolDocumentFile } from "@/modules/schooldocs/schooldocs.service";

export const dynamic = "force-dynamic";

/**
 * GET /api/v1/school-documents/:id — owner-bound, audited download (Phase 7E-M2): `schooldoc.read` / `schooldoc.manage`
 * at ALL, confidential rows only with manage, then the file layer's purpose / owner check. Missing, confidential-to-you
 * and forbidden documents all return 404.
 */
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!SCHOOLDOC_PATH_ID.test(id)) return jsonError(404, "NOT_FOUND", "Document not found.");
  const ctx = await getAuthContext().catch(() => null);
  if (!ctx) return jsonError(401, "UNAUTHENTICATED", "Please sign in to continue.");
  try {
    return privateFileResponse(await readSchoolDocumentFile(ctx, id));
  } catch (e) {
    if (e instanceof NotFoundError || e instanceof ForbiddenError) return jsonError(404, "NOT_FOUND", "Document not found.");
    console.error("school document download failed", e instanceof Error ? e.name : "unknown");
    return jsonError(503, "INTERNAL", "Document unavailable.");
  }
}
