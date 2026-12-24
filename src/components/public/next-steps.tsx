import Link from "next/link";

/** What to say, and where to go, when a page has nothing to show yet. */
export function NextSteps({ lead, links }: { lead: string; links: { href: string; label: string }[] }) {
  return (
    <div className="max-w-prose">
      <p className="text-lg">{lead}</p>
      <ul className="mt-4 border-t">
        {links.map((l) => (
          <li key={l.href} className="border-b">
            <Link href={l.href} className="flex min-h-12 items-center text-lg font-medium text-primary underline-offset-4 hover:underline focus-visible:ring-3 focus-visible:ring-ring focus-visible:outline-none">
              {l.label}
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
