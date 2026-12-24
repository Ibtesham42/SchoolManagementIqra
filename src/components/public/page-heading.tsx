import type { ReactNode } from "react";

/** Phase 8C-M2 — the title band of a public page (the page's only h1). */
export function PageHeading({ title, intro, children }: { title: string; intro?: string | null; children?: ReactNode }) {
  return (
    <div className="bg-sky-band">
      <div className="mx-auto max-w-6xl px-4 py-8 md:py-12">
        <h1 className="text-[2.1rem] leading-tight font-bold text-balance break-words text-primary md:text-5xl">{title}</h1>
        {intro && <p className="mt-3 max-w-3xl text-lg">{intro}</p>}
        {children}
      </div>
    </div>
  );
}
