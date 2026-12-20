import { FileText } from "lucide-react";

export type DownloadGroup = { category: string; rows: { href: string; title: string; description: string | null }[] };

/** Phase 8C-M2 — published PDFs by category. A group without a name (no categories at all) gets no heading. */
export function DownloadGroups({ groups }: { groups: DownloadGroup[] }) {
  if (groups.length === 0) return <p className="text-muted-foreground">No downloads yet.</p>;
  return (
    <div className="grid gap-8">
      {groups.map((g) => (
        <section key={g.category || "-"} aria-label={g.category || "Downloads"} className="grid gap-2">
          {g.category && <h2 className="text-xl font-semibold tracking-tight break-words">{g.category}</h2>}
          <ul className="grid gap-1">
            {g.rows.map((d) => (
              <li key={d.href}>
                <a href={d.href} className="flex min-h-11 items-start gap-3 rounded-md p-2 hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none">
                  <FileText aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-primary" />
                  <span className="min-w-0">
                    <span className="font-medium break-words underline-offset-4 hover:underline">{d.title}</span>
                    <span className="text-sm text-muted-foreground"> (PDF)</span>
                    {d.description && <span className="block text-sm text-muted-foreground break-words">{d.description}</span>}
                  </span>
                </a>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
