import type { Metadata } from "next";
import { CmsPageView, cmsPageMetadata } from "../cms-page-view";

export async function generateMetadata(): Promise<Metadata> {
  return cmsPageMetadata("academics", "Academics");
}

/** Phase 8C-M1 — public /academics (system page; published snapshot only). */
export default function AcademicsPage() {
  return <CmsPageView slug="academics" fallbackTitle="Academics" />;
}
