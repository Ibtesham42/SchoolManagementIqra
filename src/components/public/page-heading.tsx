import type { ReactNode } from "react";

/** Phase 8C-M2 — the title band of a public page (the page's only h1). */
export function PageHeading({ title, intro, children }: { title: string; intro?: string | null; children?: ReactNode }) {
  return (
    <div className="border-b bg-muted">
      <div className="mx-auto max-w-6xl px-4 py-7 md:py-10">
        <h1 className="border-l-4 border-site-accent pl-4 text-[1.75rem] leading-tight font-bold text-balance break-words text-primary md:text-4xl">{title}</h1>
        {intro && <p className="mt-3 max-w-3xl text-lg text-muted-foreground">{intro}</p>}
        {children}
      </div>
    </div>
  );
}
