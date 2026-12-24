import { EnquiryForm } from "./enquiry-form";

/** The admission enquiry with its form, as shown on the Admissions and Contact pages. The page signs the stamp. */
export function EnquirySection({ stamp, heading, text, compact }: { stamp: string; heading: string; text: string; compact?: boolean }) {
  return (
    <section aria-labelledby="enquiry" className={compact ? undefined : "bg-muted"}>
      <div className={compact ? "grid grid-cols-1 gap-5" : "mx-auto grid w-full max-w-6xl grid-cols-1 gap-6 px-4 py-9 md:py-14 lg:grid-cols-[1fr_2fr] lg:gap-12"}>
        <div>
          <h2 id="enquiry" className="scroll-mt-4 text-2xl font-bold text-primary md:text-[2rem]">
            {heading}
          </h2>
          <p className="mt-2 max-w-prose">{text}</p>
          <p className="mt-2 max-w-prose text-sm text-muted-foreground">Only the school&apos;s office can read what you send. Please don&apos;t write Aadhaar or bank numbers here.</p>
        </div>
        <div className="border bg-background p-4 sm:p-6">
          <EnquiryForm stamp={stamp} />
        </div>
      </div>
    </section>
  );
}
