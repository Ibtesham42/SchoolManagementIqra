import Link from "next/link";
import { SectionShell } from "./section-shell";

export type AlbumTile = { href: string; title: string; imageSrc: string | null; imageAlt: string };

export function GallerySection({ heading, albums }: { heading?: string; albums: AlbumTile[] }) {
  return (
    <SectionShell heading={heading} label="Photos" muted>
      {albums.length === 0 ? (
        <p className="text-muted-foreground">No photos yet.</p>
      ) : (
        <ul className="grid grid-cols-2 gap-x-4 gap-y-6 md:grid-cols-3 lg:grid-cols-4">
          {albums.map((a) => (
            <li key={a.href}>
              <Link href={a.href} className="group block rounded-md focus-visible:ring-3 focus-visible:ring-ring focus-visible:outline-none">
                {a.imageSrc ? (
                  // eslint-disable-next-line @next/next/no-img-element -- PUBLIC cms image through the gated file route
                  <img src={a.imageSrc} alt={a.imageAlt} className="aspect-[4/3] w-full rounded-md object-cover" loading="lazy" />
                ) : (
                  <span aria-hidden="true" className="block aspect-[4/3] w-full rounded-md bg-muted" />
                )}
                <span className="mt-2 block text-sm font-medium group-hover:underline">{a.title}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
      <p>
        <Link href="/gallery" className="inline-flex min-h-11 items-center font-medium text-primary underline underline-offset-4">
          See the gallery
        </Link>
      </p>
    </SectionShell>
  );
}
