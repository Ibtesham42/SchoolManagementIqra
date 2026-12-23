import type { Metadata } from "next";
import { CmsPageView, cmsPageMetadata } from "../cms-page-view";

export async function generateMetadata(): Promise<Metadata> {
  return cmsPageMetadata("facilities", "Facilities");
}

/** Public /facilities (standard CMS page; published snapshot only). */
export default function FacilitiesPage() {
  return <CmsPageView slug="facilities" fallbackTitle="Facilities" />;
}
