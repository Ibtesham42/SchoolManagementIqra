"use client";

import { unstable_isUnrecognizedActionError as isOutdatedPage } from "next/navigation";

/** A public page that failed: the header and menu stay, nothing internal is shown. An outdated open page must reload. */
export default function PublicError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const outdated: boolean = isOutdatedPage(error as unknown);
  return (
    <div role="alert" className="mx-auto w-full max-w-6xl px-4 py-12 md:py-20">
      <h1 className="text-[2.1rem] leading-tight font-bold text-primary">{outdated ? "This page is out of date" : "This page could not be opened"}</h1>
      <p className="mt-3 max-w-prose text-lg">
        {outdated ? "The website was updated while this page was open. Nothing was sent. Reload the page and try again." : "Something went wrong on our side. Please try again in a moment."}
      </p>
      <button
        type="button"
        onClick={outdated ? () => window.location.reload() : reset}
        className="mt-6 inline-flex min-h-12 items-center rounded-md bg-primary px-6 text-lg font-semibold text-primary-foreground hover:bg-primary/90 focus-visible:ring-3 focus-visible:ring-ring focus-visible:outline-none"
      >
        {outdated ? "Reload" : "Try again"}
      </button>
    </div>
  );
}
