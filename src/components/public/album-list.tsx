import Link from "next/link";
import { SiteImage } from "./site-image";

export type AlbumCard = { href: string; title: string; imageSrc: string | null; imageAlt: string; meta: string };

/** Published albums: the newest one large, the others beside and below it. The cover's description is its alt. */
export function AlbumList({ albums, emptyText }: { albums: AlbumCard[]; emptyText: string }) {
  if (albums.length === 0) return <p className="text-lg">{emptyText}</p>;
  return (
    <ul className="grid grid-cols-1 gap-x-5 gap-y-8 min-[420px]:grid-cols-2 lg:grid-cols-4">
      {albums.map((a, i) => (
        <li key={a.href} className={i === 0 ? "min-[420px]:col-span-2 lg:row-span-2" : undefined}>
          <Link href={a.href} className="group block focus-visible:ring-3 focus-visible:ring-ring focus-visible:ring-offset-4 focus-visible:outline-none">
            {a.imageSrc ? (
              <SiteImage src={a.imageSrc} alt={a.imageAlt} priority={i === 0} sizes={i === 0 ? "(min-width: 1024px) 36rem, 100vw" : "(min-width: 1024px) 18rem, 50vw"} className="aspect-[4/3] w-full object-cover" />
            ) : (
              <span aria-hidden="true" className="block aspect-[4/3] w-full bg-muted" />
            )}
            <span className={`mt-2.5 block font-display leading-tight font-semibold break-words text-primary group-hover:underline group-hover:underline-offset-4 ${i === 0 ? "text-2xl" : "text-lg"}`}>{a.title}</span>
            {a.meta && <span className="block text-sm text-muted-foreground">{a.meta}</span>}
          </Link>
        </li>
      ))}
    </ul>
  );
}
