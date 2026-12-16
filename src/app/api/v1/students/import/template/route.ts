import { z } from "zod";
import { getAuthContext } from "@/lib/auth/context";
import { AppError, NotFoundError, UnauthenticatedError } from "@/lib/errors";
import { exportErrorCode, STUDENT_TEMPLATE_MESSAGES } from "@/lib/http/export-errors";
import { assertSameOrigin } from "@/lib/http/upload";
import { enforce, RULES } from "@/lib/rate-limit";
import { studentImportTemplate } from "@/modules/students/student-import.service";

export const dynamic = "force-dynamic";

const formSchema = z.object({ format: z.enum(["csv", "xlsx"]) }).strict();
const BACK = "/erp/students/import";

/**
 * POST /api/v1/students/import/template — the go-live student import template (Phase 7F-M1, O31), CSV or XLSX.
 * Same-origin POST → session → rate limit → service (`admission.approve` + `student.create` ALL, never portal; no data in the file). Failed browser posts
 * redirect back to the import page with a fixed code.
 */
export async function POST(request: Request) {
  const html = (request.headers.get("accept") ?? "").includes("text/html");
  try {
    assertSameOrigin(request.headers, process.env.APP_URL);
    const ctx = await getAuthContext();
    if (!ctx) throw new UnauthenticatedError();
    await enforce(RULES.importTemplate, ctx.userId);
    const fd = await request.formData().catch(() => null);
    const parsed = formSchema.safeParse({ format: fd?.get("format") });
    if (!parsed.success) throw new NotFoundError("Template not found.");
    const { body, fileName, contentType } = await studentImportTemplate(ctx, parsed.data.format);
    return new Response(body as unknown as BodyInit, {
      headers: { "Content-Type": contentType, "Content-Disposition": `attachment; filename="${fileName}"`, "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" },
    });
  } catch (e) {
    const code = e instanceof NotFoundError ? "invalid" : exportErrorCode(e);
    if (code === "failed") console.error("student import template failed", e instanceof Error ? e.name : "unknown");
    if (html) return new Response(null, { status: 303, headers: { Location: code === "signed_out" ? "/login" : `${BACK}?template=${code}` } });
    const status = e instanceof AppError ? e.status : 500;
    return Response.json({ error: { code, message: STUDENT_TEMPLATE_MESSAGES[code] } }, { status, headers: { "Cache-Control": "no-store" } });
  }
}
