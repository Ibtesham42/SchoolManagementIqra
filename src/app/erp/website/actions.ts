"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import type { z } from "zod";
import { requireAuth } from "@/lib/auth/context";
import { formString, fromError, fromZod, type ActionState } from "@/lib/action-state";
import type { AuthContext } from "@/lib/rbac/authorize";
import { moveItem } from "@/modules/cms/cms.rules";
import {
  addSectionSchema,
  createPostSchema,
  imageMetaSchema,
  imageRefSchema,
  menuItemSchema,
  menuRefSchema,
  moveMenuItemSchema,
  pageRefSchema,
  recordRefSchema,
  albumFieldsSchema,
  sectionRefSchema,
  updateAlbumSchema,
  updateDownloadSchema,
  updateMenuItemSchema,
  updatePageMetaSchema,
  updatePostSchema,
  updateSectionSchema,
} from "@/modules/cms/cms.schemas";
import { addSection, deleteSection, getPageForEdit, publishPage, reorderSections, unpublishPage, updatePageMeta, updateSection } from "@/modules/cms/cms.service";
import { archiveDownload, archivePost, createPost, deleteDownload, deletePost, publishDownload, publishPost, removePostCover, updateDownload, updatePost } from "@/modules/cms/cms-posts.service";
import {
  archiveAlbum,
  createAlbum,
  createMenuItem,
  deleteAlbum,
  deleteMenuItem,
  getAlbumForEdit,
  moveMenuItem,
  publishAlbum,
  removeAlbumImage,
  reorderAlbumImages,
  updateAlbum,
  updateAlbumImage,
  updateMenuItem,
} from "@/modules/cms/cms-gallery.service";
import { isSectionType } from "@/modules/cms/sections";
import type { DoneCode } from "./done-notice";
import { sectionContentFromForm } from "./section-form-data";
import { SOCIAL_NETWORKS, websiteSettingsFormSchema } from "@/modules/settings/settings.schemas";
import { updateWebsiteSettings } from "@/modules/settings/settings.service";

/** Phase 8B-M3 website screens: requireAuth → Zod → service → refresh. Navigation (redirect) happens outside the try. */
const refresh = () => revalidatePath("/erp/website", "layout");

async function run<S extends z.ZodType>(schema: S, raw: unknown, call: (ctx: AuthContext, data: z.infer<S>) => Promise<string>): Promise<ActionState> {
  const ctx = await requireAuth();
  const parsed = schema.safeParse(raw);
  if (!parsed.success) return fromZod(parsed.error);
  try {
    const message = await call(ctx, parsed.data);
    refresh();
    return { ok: true, message };
  } catch (e) {
    return fromError(e);
  }
}

/** Runs a write, then navigates (outside the try: redirect throws). */
async function runThenGo<S extends z.ZodType>(schema: S, raw: unknown, call: (ctx: AuthContext, data: z.infer<S>) => Promise<string>): Promise<ActionState> {
  const ctx = await requireAuth();
  const parsed = schema.safeParse(raw);
  if (!parsed.success) return fromZod(parsed.error);
  let to: string;
  try {
    to = await call(ctx, parsed.data);
  } catch (e) {
    return fromError(e);
  }
  refresh();
  redirect(to);
}

const s = formString;
const v = (fd: FormData, name = "version") => Number(s(fd, name));
const on = (fd: FormData, name: string) => fd.get(name) === "on";
const ref = (fd: FormData) => ({ id: s(fd, "id"), version: v(fd) });
const dir = (fd: FormData) => (s(fd, "direction") === "up" ? "up" : "down");
const enc = encodeURIComponent;
/** Status changes go back to the same screen with `?done=<code>` (the control that ran them is gone after the change). */
const back = (area: "pages" | "posts" | "downloads" | "gallery", id: string, done: DoneCode) => `/erp/website/${area}/${enc(id)}?done=${done}`;

// ───────────────────────────── pages ─────────────────────────────

export async function updatePageMetaAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return run(updatePageMetaSchema, { ...ref(fd), title: s(fd, "title"), description: s(fd, "description") || undefined }, async (ctx, d) => {
    await updatePageMeta(ctx, d);
    return "Page details saved (draft). Publish to show them on the website.";
  });
}

export async function addSectionAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const type = s(fd, "type");
  if (!isSectionType(type)) return { error: "Choose a section type." };
  const pageId = s(fd, "pageId");
  return runThenGo(addSectionSchema, { pageId, version: v(fd), type, content: sectionContentFromForm(type, fd) }, async (ctx, d) => {
    await addSection(ctx, d);
    return `/erp/website/pages/${enc(pageId)}?saved=section`;
  });
}

export async function updateSectionAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const type = s(fd, "type");
  if (!isSectionType(type)) return { error: "Reload the page and try again." };
  const pageId = s(fd, "pageId");
  return runThenGo(updateSectionSchema, { pageId, version: v(fd), sectionId: s(fd, "sectionId"), content: sectionContentFromForm(type, fd), isVisible: on(fd, "isVisible") }, async (ctx, d) => {
    await updateSection(ctx, d);
    return `/erp/website/pages/${enc(pageId)}?saved=section`;
  });
}

export async function deleteSectionAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return run(sectionRefSchema, { pageId: s(fd, "pageId"), version: v(fd), sectionId: s(fd, "sectionId") }, async (ctx, d) => {
    await deleteSection(ctx, d);
    return "Section removed from the draft.";
  });
}

export async function moveSectionAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return run(sectionRefSchema, { pageId: s(fd, "pageId"), version: v(fd), sectionId: s(fd, "sectionId") }, async (ctx, d) => {
    const page = await getPageForEdit(ctx, d.pageId);
    // The version check in reorderSections refuses the move if the page changed since this screen was loaded.
    await reorderSections(ctx, { pageId: d.pageId, version: d.version, ids: moveItem(page.sections.map((x) => x.id), d.sectionId, dir(fd)) });
    return "Order saved (draft).";
  });
}

export async function publishPageAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return runThenGo(pageRefSchema, ref(fd), async (ctx, d) => {
    await publishPage(ctx, d);
    return back("pages", d.id, "published");
  });
}

export async function unpublishPageAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return runThenGo(pageRefSchema, ref(fd), async (ctx, d) => {
    await unpublishPage(ctx, d);
    return back("pages", d.id, "unpublished");
  });
}

// ───────────────────────────── posts ─────────────────────────────

const postFields = (fd: FormData) => ({
  title: s(fd, "title"),
  summary: s(fd, "summary") || undefined,
  body: s(fd, "body"),
  publishAt: s(fd, "publishAt"),
  expiresAt: s(fd, "expiresAt"),
  eventStartsAt: s(fd, "eventStartsAt"),
  eventEndsAt: s(fd, "eventEndsAt"),
  eventLocation: s(fd, "eventLocation") || undefined,
  isPinned: on(fd, "isPinned"),
});

export async function createPostAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return runThenGo(createPostSchema, { kind: s(fd, "kind"), ...postFields(fd) }, async (ctx, d) => `/erp/website/posts/${enc((await createPost(ctx, d)).id)}?saved=created`);
}

export async function updatePostAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return run(updatePostSchema, { ...ref(fd), ...postFields(fd) }, async (ctx, d) => {
    await updatePost(ctx, d);
    return "Saved.";
  });
}

export async function publishPostAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return runThenGo(recordRefSchema, ref(fd), async (ctx, d) => back("posts", d.id, (await publishPost(ctx, d)).scheduled ? "scheduled" : "published"));
}

export async function archivePostAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return runThenGo(recordRefSchema, ref(fd), async (ctx, d) => {
    await archivePost(ctx, d);
    return back("posts", d.id, "archived");
  });
}

export async function deletePostAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const kind = s(fd, "kind");
  return runThenGo(recordRefSchema, ref(fd), async (ctx, d) => {
    await deletePost(ctx, d);
    return `/erp/website/posts?kind=${enc(kind || "NOTICE")}`;
  });
}

export async function removePostCoverAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return run(recordRefSchema, ref(fd), async (ctx, d) => {
    await removePostCover(ctx, d);
    return "Image removed.";
  });
}

// ───────────────────────────── website settings (8C-M1) ─────────────────────────────

export async function saveWebsiteSettingsAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const raw = { mapEmbedUrl: s(fd, "mapEmbedUrl"), ...Object.fromEntries(SOCIAL_NETWORKS.map((n) => [`social_${n}`, s(fd, `social_${n}`)])) };
  return run(websiteSettingsFormSchema, raw, async (ctx, d) => {
    await updateWebsiteSettings(ctx, d);
    return "Saved. The website shows the change now.";
  });
}

// ───────────────────────────── downloads ─────────────────────────────

export async function updateDownloadAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return run(updateDownloadSchema, { ...ref(fd), title: s(fd, "title"), description: s(fd, "description") || undefined, category: s(fd, "category") || undefined, publishAt: s(fd, "publishAt"), expiresAt: s(fd, "expiresAt") }, async (ctx, d) => {
    await updateDownload(ctx, d);
    return "Saved.";
  });
}

export async function publishDownloadAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return runThenGo(recordRefSchema, ref(fd), async (ctx, d) => {
    await publishDownload(ctx, d);
    return back("downloads", d.id, "published");
  });
}

export async function archiveDownloadAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return runThenGo(recordRefSchema, ref(fd), async (ctx, d) => {
    await archiveDownload(ctx, d);
    return back("downloads", d.id, "archived");
  });
}

export async function deleteDownloadAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return runThenGo(recordRefSchema, ref(fd), async (ctx, d) => {
    await deleteDownload(ctx, d);
    return "/erp/website/downloads";
  });
}

// ───────────────────────────── gallery ─────────────────────────────

const albumFields = (fd: FormData) => ({ title: s(fd, "title"), description: s(fd, "description") || undefined, occasionOn: s(fd, "occasionOn"), publishAt: s(fd, "publishAt") });

export async function createAlbumAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return runThenGo(albumFieldsSchema, albumFields(fd), async (ctx, d) => `/erp/website/gallery/${enc((await createAlbum(ctx, d)).id)}?saved=created`);
}

export async function updateAlbumAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return run(updateAlbumSchema, { ...ref(fd), ...albumFields(fd) }, async (ctx, d) => {
    await updateAlbum(ctx, d);
    return "Saved.";
  });
}

export async function publishAlbumAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return runThenGo(recordRefSchema, ref(fd), async (ctx, d) => {
    await publishAlbum(ctx, d);
    return back("gallery", d.id, "published");
  });
}

export async function archiveAlbumAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return runThenGo(recordRefSchema, ref(fd), async (ctx, d) => {
    await archiveAlbum(ctx, d);
    return back("gallery", d.id, "archived");
  });
}

export async function deleteAlbumAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return runThenGo(recordRefSchema, ref(fd), async (ctx, d) => {
    await deleteAlbum(ctx, d);
    return "/erp/website/gallery";
  });
}

const imageRef = (fd: FormData) => ({ albumId: s(fd, "albumId"), version: v(fd), imageId: s(fd, "imageId") });

export async function updateAlbumImageAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return run(imageMetaSchema, { ...imageRef(fd), altText: s(fd, "altText"), caption: s(fd, "caption") || undefined }, async (ctx, d) => {
    await updateAlbumImage(ctx, d);
    return "Photo details saved.";
  });
}

export async function removeAlbumImageAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return run(imageRefSchema, imageRef(fd), async (ctx, d) => {
    await removeAlbumImage(ctx, d);
    return "Photo removed.";
  });
}

export async function moveAlbumImageAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return run(imageRefSchema, imageRef(fd), async (ctx, d) => {
    const album = await getAlbumForEdit(ctx, d.albumId);
    await reorderAlbumImages(ctx, { albumId: d.albumId, version: d.version, ids: moveItem(album.images.map((x) => x.id), d.imageId, dir(fd)) });
    return "Order saved.";
  });
}

// ───────────────────────────── menus ─────────────────────────────

const menuFields = (fd: FormData) => ({ parentId: s(fd, "parentId"), label: s(fd, "label"), href: s(fd, "href"), isVisible: on(fd, "isVisible"), openInNewTab: on(fd, "openInNewTab") });

export async function createMenuItemAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return run(menuItemSchema, { location: s(fd, "location"), ...menuFields(fd) }, async (ctx, d) => {
    await createMenuItem(ctx, d);
    return "Link added. The website menu shows it now.";
  });
}

export async function updateMenuItemAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return run(updateMenuItemSchema, { id: s(fd, "id"), ...menuFields(fd) }, async (ctx, d) => {
    await updateMenuItem(ctx, d);
    return "Link saved.";
  });
}

export async function deleteMenuItemAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return run(menuRefSchema, { id: s(fd, "id") }, async (ctx, d) => {
    await deleteMenuItem(ctx, d);
    return "Link removed (with its sub-links).";
  });
}

export async function moveMenuItemAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return run(moveMenuItemSchema, { id: s(fd, "id"), direction: dir(fd) }, async (ctx, d) => {
    await moveMenuItem(ctx, d);
    return "Order saved.";
  });
}
