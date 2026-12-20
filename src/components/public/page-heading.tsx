import type { ReactNode } from "react";

/** Phase 8C-M2 — the title band of a public listing or detail page (the page's only h1). */
export function PageHeading({ title, intro, children }: { title: string; intro?: string | null; children?: ReactNode }) {
  return (
    <div className="border-b bg-muted/40">
      <div className="mx-auto max-w-6xl px-4 py-8">
        <h1 className="text-3xl font-bold tracking-tight text-balance break-words">{title}</h1>
        {intro && <p className="mt-2 max-w-3xl text-lg text-muted-foreground">{intro}</p>}
        {children}
      </div>
    </div>
  );
}
