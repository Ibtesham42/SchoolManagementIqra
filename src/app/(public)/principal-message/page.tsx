import type { Metadata } from "next";
import { CmsPageView, cmsPageMetadata } from "../cms-page-view";

export async function generateMetadata(): Promise<Metadata> {
  return cmsPageMetadata("principal-message", "Principal's message");
}

/** Public /principal-message (standard CMS page; published snapshot only). */
export default function PrincipalMessagePage() {
  return <CmsPageView slug="principal-message" fallbackTitle="Principal's message" />;
}
