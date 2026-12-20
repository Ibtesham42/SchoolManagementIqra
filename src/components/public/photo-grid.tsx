export type Photo = { src: string; alt: string; caption: string | null };

/**
 * Phase 8C-M2 — the photos of a published album. Each photo opens full size in the same tab (a plain link, no
 * JavaScript lightbox); its required description is the alt text, the caption shows below it.
 */
export function PhotoGrid({ photos }: { photos: Photo[] }) {
  if (photos.length === 0) return <p className="text-muted-foreground">This album has no photos yet.</p>;
  return (
    <ul className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
      {photos.map((p, i) => (
        <li key={`${i}-${p.src}`}>
          <figure className="grid gap-2">
            <a href={p.src} className="block rounded-xl focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none">
              {/* eslint-disable-next-line @next/next/no-img-element -- PUBLIC cms image through the gated file route */}
              <img src={p.src} alt={p.alt} className="aspect-[4/3] w-full rounded-xl object-cover" loading={i < 3 ? "eager" : "lazy"} />
            </a>
            {p.caption && <figcaption className="text-sm text-muted-foreground break-words">{p.caption}</figcaption>}
          </figure>
        </li>
      ))}
    </ul>
  );
}
