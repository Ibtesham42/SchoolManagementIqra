import { readFileSync } from "node:fs";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { CMS_IMAGE_MAX_SIDE, processCmsImage } from "@/lib/images/photo";
import { CMS_UPLOAD_MESSAGES } from "@/lib/http/upload-errors";
import { UPLOAD_RULES, validateUpload } from "@/lib/storage/upload-rules";
import { buildMenuTree } from "@/modules/cms/cms.public";
import { eventFieldsError, menuParentError, publishWindow, requiredToEdit } from "@/modules/cms/cms.rules";
import { createPostSchema, imageMetaSchema, menuItemSchema, updatePostSchema } from "@/modules/cms/cms.schemas";
import { webpName } from "@/modules/cms/cms-posts.service";

/** Phase 8B-M2 — posts, downloads, gallery, menus: pure rules, schemas, image processing, wiring. */

const read = (p: string) => readFileSync(new URL(`../../${p}`, import.meta.url), "utf8");
const now = new Date("2026-12-16T10:00:00Z");
const h = (n: number) => new Date(now.getTime() + n * 3600_000);

describe("publish window", () => {
  it("no start → now; future start → scheduled; bad or past end refused", () => {
    expect(publishWindow(null, null, now)).toEqual({ publishAt: now, expiresAt: null });
    expect(publishWindow(h(5), h(10), now)).toEqual({ publishAt: h(5), expiresAt: h(10) });
    expect(publishWindow(h(5), h(5), now)).toHaveProperty("error");
    expect(publishWindow(h(-10), h(-1), now)).toHaveProperty("error");
    expect(publishWindow(null, now, now)).toHaveProperty("error");
  });
});

describe("events and edit rights", () => {
  it("event fields only on events; start required; end after start", () => {
    expect(eventFieldsError("NOTICE", { eventStartsAt: null, eventEndsAt: null, eventLocation: null })).toBeNull();
    expect(eventFieldsError("NEWS", { eventStartsAt: null, eventEndsAt: null, eventLocation: "Hall" })).toMatch(/Only events/);
    expect(eventFieldsError("EVENT", { eventStartsAt: null, eventEndsAt: null, eventLocation: null })).toMatch(/starts/);
    expect(eventFieldsError("EVENT", { eventStartsAt: h(2), eventEndsAt: h(1), eventLocation: null })).toMatch(/end before/);
    expect(eventFieldsError("EVENT", { eventStartsAt: h(1), eventEndsAt: h(2), eventLocation: "Ground" })).toBeNull();
  });
  it("editing anything already public needs cms.publish too (no bypass of the publish workflow)", () => {
    expect(requiredToEdit("DRAFT")).toEqual(["cms.edit"]);
    expect(requiredToEdit("PUBLISHED")).toEqual(["cms.edit", "cms.publish"]);
    expect(requiredToEdit("ARCHIVED")).toEqual(["cms.edit", "cms.publish"]);
  });
});

describe("menus", () => {
  it("two levels, same location", () => {
    expect(menuParentError(null, "HEADER", false)).toBeNull();
    expect(menuParentError(null, "HEADER", true)).toMatch(/no longer exists/);
    expect(menuParentError({ location: "FOOTER", parentId: null }, "HEADER", true)).toMatch(/same menu/);
    expect(menuParentError({ location: "HEADER", parentId: "x" }, "HEADER", true)).toMatch(/two levels/);
    expect(menuParentError({ location: "HEADER", parentId: null }, "HEADER", true)).toBeNull();
  });
  it("tree: orphans and grandchildren dropped, order kept", () => {
    const t = buildMenuTree([
      { id: "a", parentId: null, label: "About", href: "/about", openInNewTab: false },
      { id: "b", parentId: "a", label: "History", href: "/about#history", openInNewTab: false },
      { id: "c", parentId: "hidden-parent", label: "Orphan", href: "/x", openInNewTab: false },
      { id: "d", parentId: "b", label: "Too deep", href: "/y", openInNewTab: false },
      { id: "e", parentId: null, label: "Board", href: "https://example.org", openInNewTab: true },
    ]);
    expect(t).toEqual([
      { label: "About", href: "/about", openInNewTab: false, children: [{ label: "History", href: "/about#history", openInNewTab: false }] },
      { label: "Board", href: "https://example.org", openInNewTab: true, children: [] },
    ]);
  });
  it("menu input is strict; the href is checked by the service and the database", () => {
    expect(menuItemSchema.safeParse({ location: "HEADER", label: "About", href: "/about" }).success).toBe(true);
    expect(menuItemSchema.safeParse({ location: "SIDEBAR", label: "x", href: "/x" }).success).toBe(false);
    expect(menuItemSchema.safeParse({ location: "HEADER", label: "x", href: "/x", sortOrder: 1 }).success).toBe(false);
  });
});

describe("schemas", () => {
  it("posts: strict, local date-times only, kind fixed at creation", () => {
    expect(createPostSchema.safeParse({ kind: "EVENT", title: "Sports day", eventStartsAt: "2027-01-10T09:00" }).success).toBe(true);
    expect(createPostSchema.safeParse({ kind: "EVENT", title: "x", eventStartsAt: "10/01/2027" }).success).toBe(false);
    expect(createPostSchema.safeParse({ kind: "BLOG", title: "x" }).success).toBe(false);
    expect(updatePostSchema.safeParse({ id: "p1", version: 1, title: "x", kind: "NEWS" }).success).toBe(false);
    expect(updatePostSchema.safeParse({ id: "p1", version: 1, title: "x", slug: "new-url" }).success).toBe(false);
  });
  it("photos need a description", () => {
    expect(imageMetaSchema.safeParse({ albumId: "a", version: 1, imageId: "i", altText: "  " }).success).toBe(false);
    expect(imageMetaSchema.safeParse({ albumId: "a", version: 1, imageId: "i", altText: "Pupils at the science fair" }).success).toBe(true);
  });
  it("re-encoded file names", () => {
    expect(webpName("Sports day.JPG")).toBe("Sports day.webp");
    expect(webpName("C:\\fakepath\\a.b.png")).toBe("a.b.webp");
    expect(webpName("")).toBe("image.webp");
  });
});

describe("website images", () => {
  it("re-encoded to WebP, bounded size, no metadata (EXIF / GPS dropped)", async () => {
    const big = await sharp({ create: { width: 3000, height: 2000, channels: 3, background: "#3366aa" } })
      .jpeg()
      .withExifMerge({ IFD0: { Copyright: "synthetic", ImageDescription: "secret-location" } })
      .toBuffer();
    expect((await sharp(big).metadata()).exif).toBeDefined();
    const out = await processCmsImage(big);
    const meta = await sharp(out.bytes).metadata();
    expect(meta.format).toBe("webp");
    expect(Math.max(meta.width!, meta.height!)).toBe(CMS_IMAGE_MAX_SIDE);
    expect(meta.exif).toBeUndefined();
    expect(out.bytes.includes(Buffer.from("secret-location"))).toBe(false);
    // The stored bytes satisfy the cms.image purpose (WebP only, ≤ 2 MB).
    expect(validateUpload(out.bytes, "x.webp", "cms.image").mimeType).toBe("image/webp");
  });
  it("small images are not enlarged; non-images and other formats are refused", async () => {
    const small = await sharp({ create: { width: 200, height: 100, channels: 3, background: "#fff" } }).png().toBuffer();
    const out = await processCmsImage(small);
    expect([out.width, out.height]).toEqual([200, 100]);
    await expect(processCmsImage(Buffer.from("%PDF-1.7 not an image"))).rejects.toThrow(/couldn't be processed/);
    const gif = await sharp({ create: { width: 10, height: 10, channels: 3, background: "#000" } }).gif().toBuffer();
    await expect(processCmsImage(gif)).rejects.toThrow(/couldn't be processed/);
  });
  it("upload purposes: PUBLIC, cms.edit, fixed owner types; downloads are PDF only", () => {
    expect(UPLOAD_RULES["cms.image"]).toMatchObject({ visibility: "PUBLIC", uploadPermission: "cms.edit", ownerType: "CmsImage", allowed: ["image/webp"] });
    expect(UPLOAD_RULES["cms.download"]).toMatchObject({ visibility: "PUBLIC", uploadPermission: "cms.edit", ownerType: "CmsDownload", allowed: ["application/pdf"] });
    expect(() => validateUpload(Buffer.from("\x89PNG\r\n\x1a\n0000"), "x.png", "cms.download")).toThrow();
    expect(CMS_UPLOAD_MESSAGES.forbidden).toMatch(/permission/);
  });
});

describe("wiring (source)", () => {
  it("the file route applies the publication gate to cms.* files before serving them", () => {
    const route = read("src/app/api/v1/files/[id]/route.ts");
    expect(route).toMatch(/file\.purpose\.startsWith\("cms\."\)/);
    expect(route).toMatch(/isPublishedCmsFile\(id\)/);
    expect(route).toMatch(/hasPermission\(ctx, "cms\.read"\)/);
    expect(route.indexOf("hitLocal(")).toBeLessThan(route.indexOf("readStoredFile("));
  });
  it("every CMS upload route uses the shared pipeline (same-origin, cms.edit gate, rate limit, capped body)", () => {
    const lib = read("src/lib/http/cms-upload.ts");
    for (const s of ["assertSameOrigin(", 'hasPermission(ctx, "cms.edit")', "ctx.portal", "enforce(RULES.upload", "readBodyWithLimit("]) expect(lib).toContain(s);
    for (const r of ["src/app/api/v1/cms/posts/[id]/cover/route.ts", "src/app/api/v1/cms/downloads/route.ts", "src/app/api/v1/cms/albums/[id]/images/route.ts"]) expect(read(r)).toMatch(/cmsUpload\(request/);
  });
  it("every exported CMS service function checks permissions first (need)", () => {
    for (const f of ["src/modules/cms/cms-posts.service.ts", "src/modules/cms/cms-gallery.service.ts"]) {
      const src = read(f);
      const fns = [...src.matchAll(/export async function (\w+)\(ctx: AuthContext/g)];
      expect(fns.length, f).toBeGreaterThan(5);
      for (const m of fns) {
        const firstStatement = src.slice(src.indexOf("{\n", m.index) + 2).split("\n")[0]!.trim();
        expect(firstStatement, `${f} ${m[1]}`).toMatch(/^need\(ctx, "cms\.(read|edit|publish)"/);
      }
    }
  });
});
