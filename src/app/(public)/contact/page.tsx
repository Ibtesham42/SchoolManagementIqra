import type { Metadata } from "next";
import { CmsPageView, cmsPageMetadata } from "../cms-page-view";

export async function generateMetadata(): Promise<Metadata> {
  return cmsPageMetadata("contact", "Contact us");
}

/** Phase 8C-M1 — public /contact (system page; published snapshot only). */
export default function ContactPage() {
  return <CmsPageView slug="contact" fallbackTitle="Contact us" />;
}
