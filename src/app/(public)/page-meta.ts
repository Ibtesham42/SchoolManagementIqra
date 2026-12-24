import type { Metadata } from "next";
import { getSchoolProfilePublic } from "@/modules/settings/settings.public";

/** Plain descriptions of what each page is for. They state nothing about the school itself. */
const ABOUT_PAGE: Record<string, string> = {
  "/": "notices, admissions, events, photos and contact details",
  "/about": "about the school",
  "/principal-message": "a message from the Principal",
  "/history-vision": "the school's history and vision",
  "/facilities": "facilities at the school",
  "/staff": "the people who work at the school",
  "/academics": "classes and studies",
  "/admissions": "admission information and the enquiry form",
  "/notices": "notices for parents and students",
  "/news": "news from the school",
  "/events": "coming and earlier events",
  "/gallery": "photo albums",
  "/downloads": "forms, lists and circulars to download",
  "/contact": "phone, address, map and enquiry form",
  "/verify": "check that a certificate or document is genuine",
  "/assistant": "ask a question about the school",
};

/**
 * Title, description, canonical address and share preview (WhatsApp, Facebook) of a public page. `image`: the path of a
 * PUBLISHED photo of that page; without one the preview shows text only.
 */
export async function publicMetadata(o: { path: string; title: string; description?: string | null; image?: string | null; index?: boolean }): Promise<Metadata> {
  const { name } = await getSchoolProfilePublic();
  const about = ABOUT_PAGE[o.path];
  const description = o.description?.trim() || (about ? `${name}: ${about}.` : undefined);
  const home = o.path === "/";
  return {
    title: home ? { absolute: name } : o.title,
    description,
    alternates: { canonical: o.path },
    openGraph: { title: home ? name : o.title, description, url: o.path, siteName: name, type: "website", locale: "en_IN", ...(o.image ? { images: [{ url: o.image }] } : {}) },
    twitter: { card: o.image ? "summary_large_image" : "summary" },
    ...(o.index === false ? { robots: { index: false } } : {}),
  };
}
