import type { ReactNode } from "react";

/** A titled block of a public page. The heading is optional (h2; an untitled section gets an aria-label from its type). */
export function SectionShell({ heading, label, children, muted }: { heading?: string; label: string; children: ReactNode; muted?: boolean }) {
  return (
    <section aria-label={heading ? undefined : label} className={muted ? "bg-muted" : undefined}>
      <div className="mx-auto grid max-w-6xl grid-cols-1 gap-5 px-4 py-9 md:py-14">
        {heading && <h2 className="text-2xl font-bold text-balance break-words text-primary md:text-[1.75rem]">{heading}</h2>}
        {children}
      </div>
    </section>
  );
}
