import { SectionShell } from "./section-shell";

export function HighlightsSection({ heading, items }: { heading?: string; items: { title: string; text: string }[] }) {
  return (
    <SectionShell heading={heading} label="Highlights" muted>
      <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {items.map((it) => (
          <li key={it.title} className="rounded-xl border bg-card p-5">
            <h3 className="font-semibold">{it.title}</h3>
            <p className="mt-2 text-sm text-muted-foreground">{it.text}</p>
          </li>
        ))}
      </ul>
    </SectionShell>
  );
}
