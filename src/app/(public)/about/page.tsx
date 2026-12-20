import type { Metadata } from "next";
import { CmsPageView, cmsPageMetadata } from "../cms-page-view";

export async function generateMetadata(): Promise<Metadata> {
  return cmsPageMetadata("about", "About us");
}

/** Phase 8C-M1 — public /about (system page; published snapshot only). */
export default function AboutPage() {
  return <CmsPageView slug="about" fallbackTitle="About us" />;
}
