import { cookies } from "next/headers";
import { clientIpHash, getAuthContext } from "@/lib/auth/context";
import { sessionCookieName } from "@/lib/auth/session";
import { NotFoundError } from "@/lib/errors";
import { jsonError, privateFileResponse } from "@/lib/http/file-response";
import { anonymousFileMisses } from "@/lib/http/public-file-guards";
import { shrinkImage } from "@/lib/images/photo";
import { TtlCache } from "@/lib/ttl-cache";
import { hitLocal, RULES } from "@/lib/rate-limit";
import { hasPermission } from "@/lib/rbac/authorize";
import { isPublishedCmsFile } from "@/modules/cms/cms.public";
import { readStoredFile } from "@/modules/files/files.service";

export const dynamic = "force-dynamic";

/** ?w= for photos on small screens: these widths only, so one photo has at most two extra copies. Any other value → original. */
const IMAGE_WIDTHS = new Set(["480", "960"]);
const smallCopies = new TtlCache<Buffer>(5 * 60_000, 120);

const INLINE_TYPES = new Set(["image/png", "image/jpeg", "image/webp", "application/pdf"]);

/**
 * GET /api/v1/files/:id — PUBLIC files for anyone; PRIVATE files only for authorized, signed-in
 * users (audited). Missing and forbidden both return 404 so file ids can't be probed.
 *
 * Public endpoint rules (S-04): an in-process per-IP limit runs before any database access, and
 * "not found" answers for anonymous callers (no session cookie) are remembered briefly, so repeated
 * probes never reach the database. Requests without a session cookie don't touch the session table.
 * S-10: files that aren't publicly readable go through privateFileResponse (PDF = sandboxed attachment).
 */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[a-z0-9]{10,64}$/i.test(id)) return notFound();
  if (!hitLocal(RULES.filesPerIp, await clientIpHash()).allowed) {
    return Response.json({ error: { code: "RATE_LIMITED", message: "Too many requests. Please try again shortly." } }, { status: 429, headers: { "Retry-After": "60", "Cache-Control": "no-store" } });
  }
  const hasSession = !!(await cookies()).get(sessionCookieName())?.value;
  if (!hasSession && anonymousFileMisses.has(id)) return notFound();
  const ctx = hasSession ? await getAuthContext().catch(() => null) : null;
  try {
    let file = await readStoredFile(ctx, id);
    if (!file.publiclyReadable) return privateFileResponse(file);
    // Phase 8B-M2 publication gate: a website file (cms.*) is public only while the content using it is published.
    // CMS staff (cms.read) may preview drafts; everyone else gets the same 404 as a missing file.
    const cmsFile = file.purpose.startsWith("cms.");
    if (cmsFile && !(ctx && !ctx.portal && hasPermission(ctx, "cms.read")) && !(await isPublishedCmsFile(id))) throw new NotFoundError("File not found.");
    // Only now that this visitor may read the file: a smaller copy, if one was asked for.
    const w = new URL(request.url).searchParams.get("w");
    if (w && IMAGE_WIDTHS.has(w) && file.mimeType.startsWith("image/")) {
      const small = await smallCopy(file.sha256, file.bytes, Number(w));
      if (small) file = { ...file, bytes: small, mimeType: "image/webp", sha256: `${w}-${file.sha256}`, originalName: file.originalName.replace(/\.[^.]*$/, "") + ".webp" };
    }
    const disposition = INLINE_TYPES.has(file.mimeType) ? "inline" : "attachment";
    const asciiName = file.originalName.replace(/[^\x20-\x7e]/g, "_").replace(/"/g, "");
    return new Response(new Uint8Array(file.bytes), {
      headers: {
        "Content-Type": file.mimeType,
        "Content-Length": String(file.bytes.length),
        "Content-Disposition": `${disposition}; filename="${asciiName}"; filename*=UTF-8''${encodeURIComponent(file.originalName)}`,
        "X-Content-Type-Options": "nosniff",
        // Public files never change content under the same id (a new upload gets a new id).
        // Shared caches only for files anonymous visitors may read anyway (never PRIVATE or legacy).
        // Website files can be unpublished, so shared caches keep them briefly; a draft previewed by staff is never shared.
        "Cache-Control": cmsFile ? (ctx ? "private, no-store" : "public, max-age=300") : "public, max-age=86400, immutable",
        ETag: `"${file.sha256.slice(0, 32)}"`,
      },
    });
  } catch (e) {
    if (e instanceof NotFoundError) {
      if (!ctx) anonymousFileMisses.add(id);
      return notFound();
    }
    console.error("file download failed", e instanceof Error ? e.name : "unknown");
    return jsonError(503, "INTERNAL", "File unavailable.");
  }
}

/** The cached or freshly made copy; null (→ the original is sent) if it can't be made. */
async function smallCopy(sha256: string, bytes: Uint8Array, width: number): Promise<Buffer | null> {
  const key = `${sha256}:${width}`;
  const hit = smallCopies.get(key);
  if (hit) return hit;
  try {
    const made = await shrinkImage(bytes, width);
    smallCopies.set(key, made);
    return made;
  } catch {
    return null;
  }
}

function notFound() {
  return jsonError(404, "NOT_FOUND", "File not found.");
}
