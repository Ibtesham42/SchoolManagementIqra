import { richTextToPlain } from "@/lib/rich-text";
import type { PublicPage } from "@/modules/cms/cms.public";
import type { Excerpt } from "@/components/public/welcome-home";
import { fileSrc } from "./site-data";

/** Pure: at most `max` characters, cut between words. */
export function clip(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max + 1);
  const at = cut.lastIndexOf(" ");
  return `${cut.slice(0, at > 0 ? at : max).replace(/[\s,;:.–-]+$/, "")}…`;
}

/** Pure: the opening of a PUBLISHED page (its first text section; its banner photo, if any). No text → nothing. */
export function pageExcerpt(page: PublicPage | null, max = 420): Excerpt | null {
  const body = page?.sections.find((s) => s.type === "rich_text")?.content as { body?: string } | undefined;
  const text = body?.body ? richTextToPlain(body.body) : "";
  if (!page || !text) return null;
  const hero = page.sections.find((s) => s.type === "hero")?.content as { imageFileId?: string; imageAlt?: string } | undefined;
  return { title: page.title, text: clip(text, max), href: `/${page.slug}`, imageSrc: hero?.imageFileId ? fileSrc(hero.imageFileId) : null, imageAlt: hero?.imageAlt ?? "" };
}
