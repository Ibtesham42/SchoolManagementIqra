import type { Metadata } from "next";
import { CmsPageView, cmsPageMetadata } from "../cms-page-view";

export async function generateMetadata(): Promise<Metadata> {
  return cmsPageMetadata("history-vision", "History and vision");
}

/** Public /history-vision (standard CMS page; published snapshot only). */
export default function HistoryVisionPage() {
  return <CmsPageView slug="history-vision" fallbackTitle="History and vision" />;
}
