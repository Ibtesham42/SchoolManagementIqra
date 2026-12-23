import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { categoryText, STATUS_LABEL } from "./labels";

export interface DocRow {
  id: string;
  category: Parameters<typeof categoryText>[0];
  label: string | null;
  title: string;
  authority: string | null;
  expiresOn: string | null;
  confidential: boolean;
  status: keyof typeof STATUS_LABEL;
  expired: boolean;
}

/** One card per document (works at 360 px and up; the register is short). */
export function DocList({ rows }: { rows: DocRow[] }) {
  if (rows.length === 0) return <p className="text-sm text-muted-foreground">No documents here.</p>;
  return (
    <ul className="grid gap-2">
      {rows.map((r) => (
        <li key={r.id} className="grid gap-1 rounded-xl border p-3 text-sm sm:grid-cols-[1fr_auto] sm:items-center sm:gap-3">
          <span className="grid gap-0.5">
            <Link href={`/erp/school-documents/${r.id}`} className="pointer-coarse:inline-flex pointer-coarse:min-h-11 pointer-coarse:min-w-11 pointer-coarse:items-center font-medium underline-offset-4 hover:underline">
              {r.title}
            </Link>
            <span className="text-muted-foreground">
              {categoryText(r.category, r.label)}
              {r.authority ? ` · ${r.authority}` : ""}
              {r.expiresOn ? ` · expires ${r.expiresOn}` : ""}
            </span>
          </span>
          <span className="flex flex-wrap gap-1">
            {r.expired && <Badge variant="destructive">Expired</Badge>}
            {r.confidential && <Badge variant="outline">Confidential</Badge>}
            {r.status !== "CURRENT" && <Badge variant="secondary">{STATUS_LABEL[r.status]}</Badge>}
          </span>
        </li>
      ))}
    </ul>
  );
}
