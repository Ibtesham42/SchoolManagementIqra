const FILE = "/api/v1/files/";

/** Smaller copies the file route can make (route.ts IMAGE_WIDTHS). The original is at most 1600 px. */
export function srcSet(src: string): string | undefined {
  return src.startsWith(FILE) ? `${src}?w=480 480w, ${src}?w=960 960w, ${src} 1600w` : undefined;
}

/**
 * A published photo in the size the screen needs. `sizes` says how wide it is shown; the caller's class fixes its shape,
 * so nothing moves while it loads. `priority`: the photo at the top of the page.
 */
export function SiteImage({ src, alt, sizes, className, priority }: { src: string; alt: string; sizes: string; className: string; priority?: boolean }) {
  return (
    // eslint-disable-next-line @next/next/no-img-element -- PUBLIC cms image through the gated file route (unpublishing must take effect at once)
    <img src={src} srcSet={srcSet(src)} sizes={sizes} alt={alt} className={className} loading={priority ? "eager" : "lazy"} fetchPriority={priority ? "high" : "auto"} decoding="async" />
  );
}
