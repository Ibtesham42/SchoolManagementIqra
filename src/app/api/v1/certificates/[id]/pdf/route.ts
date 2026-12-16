import { getAuthContext } from "@/lib/auth/context";
import { AppError } from "@/lib/errors";
import { pdfResponse } from "@/lib/pdf/render";
import { downloadCertificate } from "@/modules/certificates/certificates.service";
import { idField } from "@/modules/students/person.schemas";

export const dynamic = "force-dynamic";

/**
 * GET /api/v1/certificates/{id}/pdf — the stored PDF of an issued (or cancelled) certificate (Phase 7C-M2).
 * `certificate.issue` at ALL; anything else → 403 / 404. Counted and audited. `private, no-store`.
 */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await getAuthContext().catch(() => null);
  if (!ctx) return Response.json({ error: { code: "UNAUTHENTICATED", message: "Please sign in." } }, { status: 401 });
  const id = idField.safeParse((await params).id);
  if (!id.success) return Response.json({ error: { code: "NOT_FOUND", message: "Certificate not found." } }, { status: 404 });
  try {
    const { bytes, fileName } = await downloadCertificate(ctx, id.data);
    return pdfResponse(bytes, fileName, "attachment");
  } catch (e) {
    if (e instanceof AppError) return Response.json({ error: { code: e.code, message: e.message } }, { status: e.status });
    console.error("certificate pdf failed", e instanceof Error ? e.name : "unknown");
    return Response.json({ error: { code: "INTERNAL", message: "The certificate could not be downloaded." } }, { status: 503 });
  }
}
