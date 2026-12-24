import { SectionShell } from "./section-shell";

export type HighlightsLayout = "columns" | "rows" | "names";

/** Short titled items. "rows": title beside its text, like a table (Academics). "names": a plain list of people (Our staff). */
export function HighlightsSection({ heading, items, layout = "columns" }: { heading?: string; items: { title: string; text: string }[]; layout?: HighlightsLayout }) {
  const H = heading ? "h3" : "h2"; // no level is skipped when the block has no title of its own
  if (layout === "rows") {
    return (
      <SectionShell heading={heading} label="Highlights">
        <ul className="divide-y border-y-2 border-foreground">
          {items.map((it, i) => (
            <li key={i} className="grid grid-cols-1 gap-x-10 gap-y-1 py-4 md:grid-cols-[minmax(0,1fr)_minmax(0,2.2fr)]">
              <H className="text-xl font-semibold break-words text-primary">{it.title}</H>
              <p className="max-w-prose break-words">{it.text}</p>
            </li>
          ))}
        </ul>
      </SectionShell>
    );
  }
  if (layout === "names") {
    return (
      <SectionShell heading={heading} label="Staff">
        <ul className="grid grid-cols-1 gap-x-12 border-t sm:grid-cols-2">
          {items.map((it, i) => (
            <li key={i} className="border-b py-3.5">
              <H className="text-xl leading-snug font-semibold break-words">{it.title}</H>
              <p className="break-words text-muted-foreground">{it.text}</p>
            </li>
          ))}
        </ul>
      </SectionShell>
    );
  }
  return (
    <SectionShell heading={heading} label="Highlights" muted>
      <ul className="grid gap-x-10 gap-y-7 sm:grid-cols-2 lg:grid-cols-3">
        {items.map((it, i) => (
          <li key={i} className="border-t-2 border-primary pt-3">
            <H className="text-lg font-semibold break-words">{it.title}</H>
            <p className="mt-1.5 break-words text-muted-foreground">{it.text}</p>
          </li>
        ))}
      </ul>
    </SectionShell>
  );
}
