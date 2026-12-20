import type { SectionType } from "@/modules/cms/sections";

/**
 * Phase 8B-M3 — turns a section editor's flat form fields into the section's content object. Pure: the service
 * validates the result with the section's strict schema (empty optional text → absent; a button only when both its
 * label and link are given; highlight rows only when filled in).
 */
export const HIGHLIGHT_ROWS = 8;

const str = (fd: FormData, name: string): string => {
  const v = fd.get(name);
  return typeof v === "string" ? v.trim() : "";
};
const opt = (fd: FormData, name: string): string | undefined => str(fd, name) || undefined;
const num = (fd: FormData, name: string): number => Number(str(fd, name) || "NaN");
const cta = (fd: FormData) => {
  const label = str(fd, "ctaLabel");
  const href = str(fd, "ctaHref");
  return label || href ? { label, href } : undefined;
};

export function sectionContentFromForm(type: SectionType, fd: FormData): Record<string, unknown> {
  const strip = (o: Record<string, unknown>) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));
  switch (type) {
    case "hero":
      return strip({ heading: str(fd, "heading"), subheading: opt(fd, "subheading"), imageFileId: opt(fd, "imageFileId"), imageAlt: opt(fd, "imageAlt"), cta: cta(fd) });
    case "rich_text":
      return strip({ heading: opt(fd, "heading"), body: str(fd, "body") });
    case "highlights": {
      const items = [];
      for (let i = 0; i < HIGHLIGHT_ROWS; i++) {
        const title = str(fd, `item${i}Title`);
        const text = str(fd, `item${i}Text`);
        if (title || text) items.push({ title, text });
      }
      return strip({ heading: opt(fd, "heading"), items });
    }
    case "latest_posts":
      return strip({ heading: opt(fd, "heading"), kind: str(fd, "kind"), count: num(fd, "count") });
    case "downloads":
      return strip({ heading: opt(fd, "heading"), category: opt(fd, "category") });
    case "gallery":
      return strip({ heading: opt(fd, "heading"), count: num(fd, "count") });
    case "call_to_action":
      return strip({ heading: str(fd, "heading"), text: opt(fd, "text"), cta: cta(fd) });
    case "contact_details":
      return { ...strip({ heading: opt(fd, "heading") }), showMap: fd.get("showMap") === "on" };
  }
}
