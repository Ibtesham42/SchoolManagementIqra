import Link from "next/link";
import { Badge } from "@/components/ui/badge";

export interface MyDuty {
  eventId: string;
  title: string;
  duty: string;
  when: string;
  venue: string | null;
  cancelled: boolean;
}

/** "My duties" card (events page and ERP dashboard). Renders nothing when there are none. */
export function MyDuties({ duties }: { duties: MyDuty[] }) {
  if (duties.length === 0) return null;
  return (
    <section className="grid gap-2 rounded-xl border p-4" aria-labelledby="my-duties-heading">
      <h2 id="my-duties-heading" className="text-lg font-semibold">
        My duties
      </h2>
      <ul className="grid gap-2 text-sm">
        {duties.map((x) => (
          <li key={x.eventId} className="flex flex-wrap items-center gap-2">
            <Link href={`/erp/events/${x.eventId}`} className="inline-flex min-h-11 items-center font-medium underline-offset-4 hover:underline">
              {x.title}
            </Link>
            <span className="text-muted-foreground">
              {x.duty} · {x.when}
              {x.venue ? ` · ${x.venue}` : ""}
            </span>
            {x.cancelled && <Badge variant="destructive">Cancelled</Badge>}
          </li>
        ))}
      </ul>
    </section>
  );
}
