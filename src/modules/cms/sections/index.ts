import { z } from "zod";
import { isSafeHref, RICH_TEXT_MAX } from "@/lib/rich-text";

/**
 * Phase 8B-M1 — homepage / page section types. Each type = a strict Zod schema here + a renderer in
 * components/public/sections + an editor form. Content is validated on every save and again at publish.
 * Images are PUBLIC stored-file ids (checked by the service: exists, PUBLIC, purpose cms.image).
 */
const text = (max: number) => z.string().trim().min(1).max(max);
const optText = (max: number) => z.string().trim().max(max).optional();
const href = z.string().trim().max(500).refine(isSafeHref, "Use a page path such as /admissions, or an https:, mailto: or tel: link.");
const cta = z.object({ label: text(40), href }).strict();
const fileId = z.string().trim().min(1).max(40);

export const SECTION_SCHEMAS = {
  hero: z.object({ heading: text(120), subheading: optText(300), imageFileId: fileId.optional(), imageAlt: optText(200), cta: cta.optional() }).strict()
    .refine((v) => !v.imageFileId || (v.imageAlt && v.imageAlt.length > 0), { message: "Describe the image for screen readers.", path: ["imageAlt"] }),
  rich_text: z.object({ heading: optText(120), body: text(RICH_TEXT_MAX) }).strict(),
  highlights: z.object({ heading: optText(120), items: z.array(z.object({ title: text(80), text: text(300) }).strict()).min(1).max(8) }).strict(),
  latest_posts: z.object({ heading: optText(120), kind: z.enum(["NOTICE", "NEWS", "EVENT"]), count: z.number().int().min(1).max(6) }).strict(),
  downloads: z.object({ heading: optText(120), category: optText(60) }).strict(),
  gallery: z.object({ heading: optText(120), count: z.number().int().min(1).max(12) }).strict(),
  call_to_action: z.object({ heading: text(120), text: optText(300), cta }).strict(),
  contact_details: z.object({ heading: optText(120), showMap: z.boolean() }).strict(),
} as const;

export type SectionType = keyof typeof SECTION_SCHEMAS;
export const SECTION_TYPES = Object.keys(SECTION_SCHEMAS) as SectionType[];
export type SectionContent<T extends SectionType> = z.infer<(typeof SECTION_SCHEMAS)[T]>;

export const SECTION_LABELS: Record<SectionType, string> = {
  hero: "Banner (heading, image, button)",
  rich_text: "Text",
  highlights: "Highlights (up to 8 cards)",
  latest_posts: "Latest notices / news / events",
  downloads: "Downloads list",
  gallery: "Latest photos",
  call_to_action: "Call to action",
  contact_details: "Contact details and map",
};

export function isSectionType(v: string): v is SectionType {
  return Object.hasOwn(SECTION_SCHEMAS, v);
}

/** Validates content for a type; returns the parsed value or the Zod error. */
export function parseSectionContent(type: string, content: unknown) {
  if (!isSectionType(type)) return { success: false as const, error: new z.ZodError([{ code: "custom", message: "Unknown section type.", path: ["type"], input: type }]) };
  return SECTION_SCHEMAS[type].safeParse(content);
}

/** File ids referenced by a section's content (the service checks they are PUBLIC cms images). */
export function sectionFileIds(type: SectionType, content: unknown): string[] {
  if (type === "hero" && content && typeof content === "object" && "imageFileId" in content && typeof content.imageFileId === "string") return [content.imageFileId];
  return [];
}
