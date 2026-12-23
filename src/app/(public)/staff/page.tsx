import type { Metadata } from "next";
import { CmsPageView, cmsPageMetadata } from "../cms-page-view";

export async function generateMetadata(): Promise<Metadata> {
  return cmsPageMetadata("staff", "Our staff");
}

/** Public /staff (standard CMS page; published snapshot only; typed by the school, never read from HR records). */
export default function StaffPage() {
  return <CmsPageView slug="staff" fallbackTitle="Our staff" />;
}
