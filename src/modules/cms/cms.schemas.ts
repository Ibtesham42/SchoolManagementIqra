import { z } from "zod";
import { SECTION_TYPES } from "./sections";

/** Phase 8B-M1 — CMS page and section inputs (strict; content is validated per section type in the service). */
const id = z.string().trim().min(1).max(40);
const version = z.number().int().min(1);

export const pageRefSchema = z.object({ id, version }).strict();
export const updatePageMetaSchema = z.object({ id, version, title: z.string().trim().min(1).max(150), description: z.string().trim().max(300).optional() }).strict();
export const addSectionSchema = z.object({ pageId: id, version, type: z.enum(SECTION_TYPES as [string, ...string[]]), content: z.unknown() }).strict();
export const updateSectionSchema = z.object({ pageId: id, version, sectionId: id, content: z.unknown(), isVisible: z.boolean() }).strict();
export const sectionRefSchema = z.object({ pageId: id, version, sectionId: id }).strict();
export const reorderSectionsSchema = z.object({ pageId: id, version, ids: z.array(id).min(1).max(50) }).strict();

export type PageRefInput = z.infer<typeof pageRefSchema>;
export type UpdatePageMetaInput = z.infer<typeof updatePageMetaSchema>;
export type AddSectionInput = z.infer<typeof addSectionSchema>;
export type UpdateSectionInput = z.infer<typeof updateSectionSchema>;
export type SectionRefInput = z.infer<typeof sectionRefSchema>;
export type ReorderSectionsInput = z.infer<typeof reorderSectionsSchema>;

// ───────────────────────────── 8B-M2: posts, downloads, gallery, menus ─────────────────────────────

/** School-local "YYYY-MM-DDTHH:mm" from <input type="datetime-local">; converted with the school time zone. */
const localDateTime = z.string().trim().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/, "Use a valid date and time.");
const optLocalDateTime = z.union([localDateTime, z.literal("")]).optional();
const title = z.string().trim().min(1, "Enter a title.").max(150);
const summary = z.string().trim().max(300).optional();

export const postKindSchema = z.enum(["NOTICE", "NEWS", "EVENT"]);
const postFields = {
  title,
  summary,
  body: z.string().max(20000).default(""),
  publishAt: optLocalDateTime,
  expiresAt: optLocalDateTime,
  eventStartsAt: optLocalDateTime,
  eventEndsAt: optLocalDateTime,
  eventLocation: z.string().trim().max(150).optional(),
  isPinned: z.boolean().default(false),
};
export const createPostSchema = z.object({ kind: postKindSchema, ...postFields }).strict();
export const updatePostSchema = z.object({ id, version, ...postFields }).strict();
export const recordRefSchema = z.object({ id, version }).strict();

export const downloadFieldsSchema = z.object({ title, description: summary, category: z.string().trim().max(60).optional(), publishAt: optLocalDateTime, expiresAt: optLocalDateTime }).strict();
export const updateDownloadSchema = downloadFieldsSchema.extend({ id, version }).strict();

export const albumFieldsSchema = z.object({ title, description: summary, occasionOn: z.union([z.string().regex(/^\d{4}-\d{2}-\d{2}$/), z.literal("")]).optional(), publishAt: optLocalDateTime }).strict();
export const updateAlbumSchema = albumFieldsSchema.extend({ id, version }).strict();
export const imageMetaSchema = z.object({ albumId: id, version, imageId: id, altText: z.string().trim().min(1, "Describe the photo for screen readers.").max(200), caption: z.string().trim().max(200).optional() }).strict();
export const imageRefSchema = z.object({ albumId: id, version, imageId: id }).strict();
export const reorderImagesSchema = z.object({ albumId: id, version, ids: z.array(id).min(1).max(500) }).strict();

export const menuLocationSchema = z.enum(["HEADER", "FOOTER"]);
export const menuItemSchema = z
  .object({ location: menuLocationSchema, parentId: z.union([id, z.literal("")]).optional(), label: z.string().trim().min(1, "Enter a label.").max(60), href: z.string().trim().min(1).max(500), isVisible: z.boolean().default(true), openInNewTab: z.boolean().default(false) })
  .strict();
export const updateMenuItemSchema = menuItemSchema.omit({ location: true }).extend({ id }).strict();
export const menuRefSchema = z.object({ id }).strict();
export const moveMenuItemSchema = z.object({ id, direction: z.enum(["up", "down"]) }).strict();

export type CreatePostInput = z.infer<typeof createPostSchema>;
export type UpdatePostInput = z.infer<typeof updatePostSchema>;
export type RecordRefInput = z.infer<typeof recordRefSchema>;
export type DownloadFieldsInput = z.infer<typeof downloadFieldsSchema>;
export type UpdateDownloadInput = z.infer<typeof updateDownloadSchema>;
export type AlbumFieldsInput = z.infer<typeof albumFieldsSchema>;
export type UpdateAlbumInput = z.infer<typeof updateAlbumSchema>;
export type ImageMetaInput = z.infer<typeof imageMetaSchema>;
export type ImageRefInput = z.infer<typeof imageRefSchema>;
export type ReorderImagesInput = z.infer<typeof reorderImagesSchema>;
export type MenuItemInput = z.infer<typeof menuItemSchema>;
export type UpdateMenuItemInput = z.infer<typeof updateMenuItemSchema>;
