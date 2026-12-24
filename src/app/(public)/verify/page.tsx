import type { Metadata } from "next";
import { getSchoolName } from "@/modules/settings/settings.public";
import { PageHeading } from "@/components/public/page-heading";
import { VerifyForm } from "./verify-form";

export const metadata: Metadata = {
  title: "Verify a document",
  description: "Check that a certificate or document issued by the school is genuine.",
  referrer: "no-referrer",
};

/** Phase 8A-M1 (ADR-052, closes KI-037) — public check of a document's verification code. */
export default async function VerifyPage() {
  const schoolName = await getSchoolName();
  return (
    <>
      <PageHeading title="Verify a document" intro={`Check that a certificate, receipt or report card was really issued by ${schoolName}.`} />
      <div className="mx-auto grid w-full max-w-6xl grid-cols-1 gap-9 px-4 py-9 md:grid-cols-2 md:gap-16 md:py-14">
        <div className="max-w-md min-w-0">
          <VerifyForm />
        </div>
        <div className="max-w-prose">
          <h2 className="text-xl font-bold">Where is the code?</h2>
          <p className="mt-1.5">It is printed at the bottom of the document. Type it exactly as you see it.</p>
          <h2 className="mt-5 text-xl font-bold">What will you see?</h2>
          <p className="mt-1.5">Only whether the document is genuine. Personal details of the holder are never shown.</p>
        </div>
      </div>
    </>
  );
}
