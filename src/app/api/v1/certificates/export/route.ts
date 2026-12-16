import { getAuthContext } from "@/lib/auth/context";
import { AppError, UnauthenticatedError, ValidationError } from "@/lib/errors";
import { CERTIFICATE_EXPORT_MESSAGES, exportErrorCode } from "@/lib/http/export-errors";
import { assertSameOrigin, readBodyWithLimit } from "@/lib/http/upload";
import { enforce, RULES } from "@/lib/rate-limit";
import { certificateExportSchema } from "@/modules/certificates/certificates.schemas";
import { exportCertificateRegister } from "@/modules/certificates/certificates.service";

export const dynamic = "force-dynamic";

const MAX_FORM_BYTES = 1024;

/**
 * POST /api/v1/certificates/export — the certificate register as CSV (Phase 7F-M4). Same pattern as the other exports:
 * same-origin → session → rate limit (`RULES.export`) → small form body → Zod → service (`export.run` + a certificate
 * permission at ALL; whitelisted columns; ≤ 5,000 rows, formula-safe, audited with filters and row count only).
 */
export async function POST(request: Request) {
  const html = (request.headers.get("accept") ?? "").includes("text/html");
  try {
    assertSameOrigin(request.headers, process.env.APP_URL);
    const ctx = await getAuthContext();
    if (!ctx) throw new UnauthenticatedError();
    await enforce(RULES.export, ctx.userId);
    const length = Number(request.headers.get("content-length") ?? "NaN");
    if (!(length <= MAX_FORM_BYTES) || !(request.headers.get("content-type") ?? "").startsWith("application/x-www-form-urlencoded")) throw new ValidationError("Invalid export request.");
    const form = new URLSearchParams(new TextDecoder().decode(await readBodyWithLimit(request.body, MAX_FORM_BYTES, { timeoutMs: 10_000 })));
    const parsed = certificateExportSchema.safeParse({ type: form.get("type") ?? "", status: form.get("status") ?? "", q: form.get("q") ?? "" });
    if (!parsed.success) throw new ValidationError("Invalid register filters.");
    const { csv, fileName } = await exportCertificateRegister(ctx, parsed.data);
    return new Response(csv, {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="${fileName.replace(/[^A-Za-z0-9._-]/g, "_")}"`,
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (e) {
    const code = exportErrorCode(e);
    if (code === "failed") console.error("certificate register export failed", e instanceof Error ? e.name : "unknown");
    if (html) return new Response(null, { status: 303, headers: { Location: code === "signed_out" ? "/login" : `/erp/certificates?export=${code}` } });
    const status = e instanceof AppError ? e.status : 500;
    return Response.json({ error: { code, message: CERTIFICATE_EXPORT_MESSAGES[code] } }, { status, headers: { "Cache-Control": "no-store" } });
  }
}
