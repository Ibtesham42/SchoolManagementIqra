import type { Metadata } from "next";
import { formStamp } from "@/modules/enquiries/enquiries.rules";
import { CmsPageView, cmsPageMetadata } from "../cms-page-view";
import { EnquiryForm } from "./enquiry-form";

export async function generateMetadata(): Promise<Metadata> {
  return cmsPageMetadata("admissions", "Admissions");
}

/**
 * Phase 8C-M1 — public /admissions (system page; published snapshot only). Phase 8C-M3 — followed by the admission
 * enquiry form (stored for the admission office; no account needed). The stamp is signed on every render.
 */
export default function AdmissionsPage() {
  return (
    <>
      <CmsPageView slug="admissions" fallbackTitle="Admissions" />
      <section aria-labelledby="enquiry" className="border-t">
        <div className="mx-auto grid w-full max-w-3xl gap-4 px-4 py-8 md:py-12">
          <h2 id="enquiry" className="text-2xl font-semibold tracking-tight">
            Admission enquiry
          </h2>
          <p className="text-muted-foreground">Send your details and the admission office will contact you.</p>
          <EnquiryForm stamp={formStamp()} />
        </div>
      </section>
    </>
  );
}
