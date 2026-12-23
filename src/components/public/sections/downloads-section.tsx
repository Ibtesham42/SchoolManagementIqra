import { FileText } from "lucide-react";
import { SectionShell } from "./section-shell";

export type DownloadRow = { href: string; title: string; description: string | null };

export function DownloadsSection({ heading, rows }: { heading?: string; rows: DownloadRow[] }) {
  return (
    <SectionShell heading={heading} label="Downloads">
      {rows.length === 0 ? (
        <p className="text-muted-foreground">No downloads yet.</p>
      ) : (
        <ul className="divide-y border-y">
          {rows.map((d) => (
            <li key={d.href}>
              <a href={d.href} className="flex min-h-11 items-start gap-3 px-1 py-3.5 hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring focus-visible:outline-none">
                <FileText aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-primary" />
                <span>
                  <span className="font-medium underline-offset-4 hover:underline">{d.title}</span>
                  <span className="text-sm text-muted-foreground"> (PDF)</span>
                  {d.description && <span className="block text-sm text-muted-foreground">{d.description}</span>}
                </span>
              </a>
            </li>
          ))}
        </ul>
      )}
    </SectionShell>
  );
}
