import Link from "next/link";

export type AlbumCard = { href: string; title: string; imageSrc: string | null; imageAlt: string; meta: string };

/** Phase 8C-M2 — published albums: two columns on phones, up to four on desktop. The cover's description is its alt. */
export function AlbumList({ albums, emptyText }: { albums: AlbumCard[]; emptyText: string }) {
  if (albums.length === 0) return <p className="text-muted-foreground">{emptyText}</p>;
  return (
    <ul className="grid grid-cols-1 gap-x-5 gap-y-7 min-[420px]:grid-cols-2 md:grid-cols-3 lg:grid-cols-4">
      {albums.map((a) => (
        <li key={a.href}>
          <Link href={a.href} className="group block rounded-md focus-visible:ring-3 focus-visible:ring-ring focus-visible:outline-none">
            {a.imageSrc ? (
              // eslint-disable-next-line @next/next/no-img-element -- PUBLIC cms image through the gated file route
              <img src={a.imageSrc} alt={a.imageAlt} className="aspect-[4/3] w-full rounded-md object-cover" loading="lazy" />
            ) : (
              <span aria-hidden="true" className="block aspect-[4/3] w-full rounded-md bg-muted" />
            )}
            <span className="mt-2.5 block font-semibold break-words group-hover:underline">{a.title}</span>
            {a.meta && <span className="block text-sm text-muted-foreground">{a.meta}</span>}
          </Link>
        </li>
      ))}
    </ul>
  );
}
