import { getAuthContext } from "@/lib/auth/context";
import { AppError, UnauthenticatedError, ValidationError } from "@/lib/errors";
import { exportErrorCode, TRANSPORT_REPORT_EXPORT_MESSAGES } from "@/lib/http/export-errors";
import { assertSameOrigin, readBodyWithLimit } from "@/lib/http/upload";
import { enforce, RULES } from "@/lib/rate-limit";
import { transportReportQuerySchema } from "@/modules/transport/transport.schemas";
import { exportTransportReport } from "@/modules/transport/transport-reports.service";

export const dynamic = "force-dynamic";

const MAX_FORM_BYTES = 1024;

/**
 * POST /api/v1/transport/reports/{name}/export — a transport report as CSV (Phase 7A-M5). Same pattern as the fee
 * report export: same-origin → session → rate limit (`RULES.export`) → small form body → Zod → service
 * (`transport.read` ALL + `export.run`; the reconciliation also `transport.manage` or `fee.report` ALL; ≤ 5,000 rows,
 * formula-safe, audited with filters and row count only). Failed browser posts go back with a fixed code.
 */
export async function POST(request: Request, { params }: { params: Promise<{ name: string }> }) {
  const html = (request.headers.get("accept") ?? "").includes("text/html");
  try {
    assertSameOrigin(request.headers, process.env.APP_URL);
    const ctx = await getAuthContext();
    if (!ctx) throw new UnauthenticatedError();
    await enforce(RULES.export, ctx.userId);
    const length = Number(request.headers.get("content-length") ?? "NaN");
    if (!(length <= MAX_FORM_BYTES) || !(request.headers.get("content-type") ?? "").startsWith("application/x-www-form-urlencoded")) throw new ValidationError("Invalid export request.");
    const form = new URLSearchParams(new TextDecoder().decode(await readBodyWithLimit(request.body, MAX_FORM_BYTES, { timeoutMs: 10_000 })));
    const parsed = transportReportQuerySchema.safeParse({ report: (await params).name, academicSessionId: form.get("academicSessionId") ?? "" });
    if (!parsed.success) throw new ValidationError("Invalid report filters.");
    // M6 review L-1: the reconciliation CSV dry-runs the same charge sync as "Check now" — share its per-user bucket.
    if (parsed.data.report === "reconciliation") await enforce(RULES.transportReconciliation, ctx.userId);
    const { csv, fileName } = await exportTransportReport(ctx, parsed.data);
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
    if (code === "failed") console.error("transport report export failed", e instanceof Error ? e.name : "unknown");
    if (html) return new Response(null, { status: 303, headers: { Location: code === "signed_out" ? "/login" : `/erp/transport/reports?export=${code}` } });
    const status = e instanceof AppError ? e.status : 500;
    return Response.json({ error: { code, message: TRANSPORT_REPORT_EXPORT_MESSAGES[code] } }, { status, headers: { "Cache-Control": "no-store" } });
  }
}
