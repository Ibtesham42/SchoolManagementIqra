import { z } from "zod";
import { getAuthContext } from "@/lib/auth/context";
import { AppError, NotFoundError, UnauthenticatedError } from "@/lib/errors";
import { exportErrorCode, LIBRARY_TEMPLATE_MESSAGES } from "@/lib/http/export-errors";
import { assertSameOrigin } from "@/lib/http/upload";
import { enforce, RULES } from "@/lib/rate-limit";
import { catalogueImportTemplate } from "@/modules/library/catalogue.service";

export const dynamic = "force-dynamic";

const formSchema = z.object({ format: z.enum(["csv", "xlsx"]) }).strict();
const BACK = "/erp/library/import";

/**
 * POST /api/v1/library/catalogue/template — the legacy catalogue import template (Phase 7B-M2, O14), CSV or XLSX.
 * Same-origin POST → session → rate limit → service (`library.manage` ALL; no data in the file). Failed browser posts
 * redirect back to the import page with a fixed code.
 */
export async function POST(request: Request) {
  const html = (request.headers.get("accept") ?? "").includes("text/html");
  try {
    assertSameOrigin(request.headers, process.env.APP_URL);
    const ctx = await getAuthContext();
    if (!ctx) throw new UnauthenticatedError();
    await enforce(RULES.libraryTemplate, ctx.userId);
    const fd = await request.formData().catch(() => null);
    const parsed = formSchema.safeParse({ format: fd?.get("format") });
    if (!parsed.success) throw new NotFoundError("Template not found.");
    const { body, fileName, contentType } = await catalogueImportTemplate(ctx, parsed.data.format);
    return new Response(body as unknown as BodyInit, {
      headers: { "Content-Type": contentType, "Content-Disposition": `attachment; filename="${fileName}"`, "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" },
    });
  } catch (e) {
    const code = e instanceof NotFoundError ? "invalid" : exportErrorCode(e);
    if (code === "failed") console.error("library template failed", e instanceof Error ? e.name : "unknown");
    if (html) return new Response(null, { status: 303, headers: { Location: code === "signed_out" ? "/login" : `${BACK}?template=${code}` } });
    const status = e instanceof AppError ? e.status : 500;
    return Response.json({ error: { code, message: LIBRARY_TEMPLATE_MESSAGES[code] } }, { status, headers: { "Cache-Control": "no-store" } });
  }
}
