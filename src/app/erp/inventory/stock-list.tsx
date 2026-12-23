import Link from "next/link";
import { Badge } from "@/components/ui/badge";

export interface StockRow {
  id: string;
  name: string;
  unit: string;
  category: string;
  reorderLevel: number | null;
  total: number;
  low: boolean;
  byLocation: { locationId: string; location: string; quantity: number }[];
}

/** Stock rows: cards below md, a table from md up. */
export function StockList({ rows }: { rows: StockRow[] }) {
  if (rows.length === 0) return <p className="text-sm text-muted-foreground">No items here.</p>;
  const where = (r: StockRow) => r.byLocation.map((l) => `${l.location} ${l.quantity}`).join(" · ") || "none in stock";
  return (
    <>
      <ul className="grid gap-3 md:hidden">
        {rows.map((r) => (
          <li key={r.id} className="grid gap-1 rounded-xl border p-4">
            <Link href={`/erp/inventory/items/${r.id}`} className="pointer-coarse:inline-flex pointer-coarse:min-h-11 pointer-coarse:min-w-11 pointer-coarse:items-center font-medium underline-offset-4 hover:underline">
              {r.name}
            </Link>
            <span className="flex flex-wrap items-center gap-2 text-sm">
              {r.total} {r.unit}
              {r.low && <Badge variant="destructive">Low</Badge>}
              <span className="text-muted-foreground">{r.category}</span>
            </span>
            <span className="text-xs text-muted-foreground">{where(r)}</span>
          </li>
        ))}
      </ul>
      <table className="hidden w-full text-sm md:table">
        <thead>
          <tr className="border-b text-left">
            <th className="py-2 pr-2 font-medium">Item</th>
            <th className="py-2 pr-2 font-medium">Category</th>
            <th className="py-2 pr-2 font-medium">On hand</th>
            <th className="py-2 pr-2 font-medium">Reorder at</th>
            <th className="py-2 pr-2 font-medium">Where</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id} className="border-b">
              <td className="py-2 pr-2">
                <Link href={`/erp/inventory/items/${r.id}`} className="pointer-coarse:inline-flex pointer-coarse:min-h-11 pointer-coarse:min-w-11 pointer-coarse:items-center underline-offset-4 hover:underline">
                  {r.name}
                </Link>
              </td>
              <td className="py-2 pr-2">{r.category}</td>
              <td className="py-2 pr-2">
                {r.total} {r.unit} {r.low && <Badge variant="destructive">Low</Badge>}
              </td>
              <td className="py-2 pr-2">{r.reorderLevel ?? "—"}</td>
              <td className="py-2 pr-2 text-muted-foreground">{where(r)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}
