import { SiteLink } from "../site-link";

export type HeroProps = { heading: string; subheading?: string; imageSrc?: string; imageAlt?: string; cta?: { label: string; href: string }; first: boolean };

/** Banner. The first section's heading is the page's h1. The image is a published PUBLIC cms.image (WebP). */
export function HeroSection({ heading, subheading, imageSrc, imageAlt, cta, first }: HeroProps) {
  const H = first ? "h1" : "h2";
  return (
    <section className="bg-primary/5">
      <div className="mx-auto grid max-w-6xl items-center gap-6 px-4 py-10 md:grid-cols-2 md:py-16">
        <div className="grid gap-4">
          <H className="text-3xl font-bold tracking-tight text-balance sm:text-4xl">{heading}</H>
          {subheading && <p className="text-lg text-muted-foreground">{subheading}</p>}
          {cta && (
            <p>
              <SiteLink href={cta.href} className="inline-flex min-h-11 items-center rounded-md bg-primary px-5 font-medium text-primary-foreground hover:bg-primary/90 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none">
                {cta.label}
              </SiteLink>
            </p>
          )}
        </div>
        {imageSrc && (
          // eslint-disable-next-line @next/next/no-img-element -- PUBLIC cms image through the gated file route
          <img src={imageSrc} alt={imageAlt ?? ""} className="aspect-video w-full rounded-xl object-cover" fetchPriority={first ? "high" : "auto"} loading={first ? "eager" : "lazy"} />
        )}
      </div>
    </section>
  );
}
