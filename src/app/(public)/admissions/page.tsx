import { formStamp } from "@/modules/enquiries/enquiries.rules";
import { getPublishedPage, listPublishedDownloads } from "@/modules/cms/cms.public";
import { DownloadsSection } from "@/components/public/sections/downloads-section";
import { CmsPageView, cmsPageMetadata } from "../cms-page-view";
import { fileSrc } from "../site-data";
import { EnquirySection } from "./enquiry-section";

export const generateMetadata = () => cmsPageMetadata("admissions", "Admissions");

/**
 * Phase 8C-M1 — public /admissions (system page; published snapshot only), then the published documents filed under an
 * "Admission…" category (unless the page already lists downloads), then the admission enquiry form (8C-M3; stored for the
 * admission office, no account needed). The stamp is signed on every render.
 */
export default async function AdmissionsPage() {
  const [page, downloads] = await Promise.all([getPublishedPage("admissions"), listPublishedDownloads()]);
  const papers = page?.sections.some((s) => s.type === "downloads") ? [] : downloads.filter((d) => /admission/i.test(d.category ?? ""));
  const hasMore = (page?.sections.length ?? 0) > 0 || papers.length > 0;
  return (
    <>
      <CmsPageView slug="admissions" fallbackTitle="Admissions" jump={hasMore ? { href: "#enquiry", label: "Go to the enquiry form" } : undefined} />
      {papers.length > 0 && <DownloadsSection heading="Forms and documents" rows={papers.map((d) => ({ href: fileSrc(d.fileId), title: d.title, description: d.description }))} />}
      <EnquirySection stamp={formStamp()} heading="Admission enquiry" text="Send your details and the admission office will contact you." />
    </>
  );
}
