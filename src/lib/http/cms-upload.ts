import { getAuthContext } from "@/lib/auth/context";
import { ForbiddenError, UnauthenticatedError } from "@/lib/errors";
import { assertSameOrigin, assertUploadHeaders, parseMultipart, readBodyWithLimit, UploadSlots } from "@/lib/http/upload";
import { CMS_UPLOAD_MESSAGES, errorStatus, uploadErrorCode } from "@/lib/http/upload-errors";
import { enforce, RULES } from "@/lib/rate-limit";
import { hasPermission, type AuthContext } from "@/lib/rbac/authorize";
import { UPLOAD_REQUEST_MAX_BYTES } from "@/lib/storage/upload-limits";

/** At most 2 CMS uploads processed at once per server instance (images are decoded in memory by sharp). */
const slots = new UploadSlots(2);

/**
 * Phase 8B-M2 — the shared pipeline of the CMS upload routes (the notices / homework pipeline): same-origin → session →
 * cms.edit gate (before an upload slot or the body is taken; portal accounts refused) → rate limit → headers → capped
 * read → multipart → the route's service call. JSON (or a 303 for plain form posts); fixed CMS wording, never internals.
 */
export async function cmsUpload(request: Request, label: string, back: string, handle: (ctx: AuthContext, form: FormData) => Promise<unknown>): Promise<Response> {
  // Plain form posts (no JavaScript) get a 303 back to the ERP screen with a fixed status code; `back` is built by the
  // route from validated ids, never from the request.
  const html = (request.headers.get("accept") ?? "").includes("text/html");
  const redirect = (location: string) => new Response(null, { status: 303, headers: { Location: location, "Cache-Control": "no-store" } });
  try {
    assertSameOrigin(request.headers, process.env.APP_URL);
    const ctx = await getAuthContext();
    if (!ctx) throw new UnauthenticatedError();
    if (ctx.portal || !hasPermission(ctx, "cms.edit")) throw new ForbiddenError();
    await enforce(RULES.upload, ctx.userId);
    assertUploadHeaders(request.headers, UPLOAD_REQUEST_MAX_BYTES);
    const result = await slots.run(async () => handle(ctx, await parseMultipart(await readBodyWithLimit(request.body, UPLOAD_REQUEST_MAX_BYTES), request.headers.get("content-type")!)));
    if (html) return redirect(`${back}?upload=ok`);
    return Response.json({ ok: true, ...(result && typeof result === "object" ? result : {}) }, { status: 201, headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    const code = uploadErrorCode(e);
    if (code === "failed") console.error(`${label} upload failed`, e instanceof Error ? e.name : "unknown");
    if (html) return redirect(e instanceof UnauthenticatedError ? "/login" : `${back}?upload=${code}`);
    return Response.json({ error: { code, message: CMS_UPLOAD_MESSAGES[code] } }, { status: errorStatus(e), headers: { "Cache-Control": "no-store" } });
  }
}

/** A form text field as a string ("" when absent or a file). */
export const field = (form: FormData, name: string): string => {
  const v = form.get(name);
  return typeof v === "string" ? v : "";
};
