import type { ReactNode } from "react";

/** A titled block of a public page. The heading is optional (h2; an untitled section gets an aria-label from its type). */
export function SectionShell({ heading, label, children, muted }: { heading?: string; label: string; children: ReactNode; muted?: boolean }) {
  return (
    <section aria-label={heading ? undefined : label} className={muted ? "bg-muted/40" : undefined}>
      <div className="mx-auto grid max-w-6xl gap-4 px-4 py-8 md:py-12">
        {heading && <h2 className="text-2xl font-semibold tracking-tight">{heading}</h2>}
        {children}
      </div>
    </section>
  );
}
