import { SectionShell } from "./section-shell";

export function HighlightsSection({ heading, items }: { heading?: string; items: { title: string; text: string }[] }) {
  return (
    <SectionShell heading={heading} label="Highlights" muted>
      <ul className="grid gap-x-10 gap-y-7 sm:grid-cols-2 lg:grid-cols-3">
        {items.map((it) => (
          <li key={it.title} className="border-t-2 border-primary pt-3">
            <h3 className="text-lg font-semibold break-words">{it.title}</h3>
            <p className="mt-1.5 break-words text-muted-foreground">{it.text}</p>
          </li>
        ))}
      </ul>
    </SectionShell>
  );
}
