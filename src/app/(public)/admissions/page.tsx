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
      <section aria-labelledby="enquiry" className="border-t bg-muted">
        <div className="mx-auto grid w-full max-w-6xl grid-cols-1 gap-6 px-4 py-9 md:py-14 lg:grid-cols-[1fr_2fr] lg:gap-12">
          <div>
            <h2 id="enquiry" className="scroll-mt-4 text-2xl font-bold text-primary md:text-[1.75rem]">
              Admission enquiry
            </h2>
            <p className="mt-2 max-w-prose text-muted-foreground">Send your details and the admission office will contact you.</p>
          </div>
          <div className="rounded-md border bg-background p-4 sm:p-6">
            <EnquiryForm stamp={formStamp()} />
          </div>
        </div>
      </section>
    </>
  );
}
