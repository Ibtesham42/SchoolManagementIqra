import type { Metadata } from "next";
import Link from "next/link";
import { getSchoolName } from "@/modules/settings/settings.public";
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
    <div className="flex flex-1 items-start justify-center bg-muted px-4 py-8 sm:items-center md:py-14">
      <div className="w-full max-w-md rounded-md border bg-card p-5 sm:p-7">
        <p className="text-sm font-medium text-primary">{schoolName}</p>
        <h1 className="mt-1 text-[1.75rem] leading-tight font-bold text-primary">Verify a document</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          Enter the verification code printed at the bottom of the certificate or document. The check shows only whether the document is genuine — never the
          holder&apos;s personal details.
        </p>
        <div className="mt-5">
          <VerifyForm />
        </div>
        <p className="mt-6 text-sm">
          <Link href="/" className="inline-flex min-h-11 items-center text-primary underline-offset-4 hover:underline">
            Back to the home page
          </Link>
        </p>
      </div>
    </div>
  );
}
