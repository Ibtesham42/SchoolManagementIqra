/**
 * Phase 8C-M1 (P8-O3) — the contact map. `src` is a Google Maps embed address validated when saved, and the CSP
 * frame-src allows only https://www.google.com. Sandboxed (no top navigation, no forms), lazy, no referrer; the text
 * address and the "Open in Google Maps" link beside it are the fallback.
 */
export function MapEmbed({ src, title }: { src: string; title: string }) {
  return (
    <div className="overflow-hidden rounded-xl border">
      <iframe
        src={src}
        title={title}
        className="block aspect-[4/3] w-full sm:aspect-video"
        loading="lazy"
        referrerPolicy="no-referrer"
        sandbox="allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox"
        allowFullScreen
      />
    </div>
  );
}
