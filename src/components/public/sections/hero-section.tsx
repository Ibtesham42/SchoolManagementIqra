import { SiteImage } from "../site-image";
import { SiteLink } from "../site-link";

export type HeroProps = {
  heading: string;
  subheading?: string;
  imageSrc?: string;
  imageAlt?: string;
  cta?: { label: string; href: string };
  first: boolean;
};

/**
 * Banner on navy: the photo comes first on phones and fills the right half from md. The first section's heading is the
 * page's h1. The image is a published PUBLIC cms.image (WebP); its box has a fixed ratio, so nothing moves as it loads.
 */
export function HeroSection({ heading, subheading, imageSrc, imageAlt, cta, first }: HeroProps) {
  const H = first ? "h1" : "h2";
  return (
    <section className="on-navy bg-primary text-primary-foreground">
      <div className={`mx-auto max-w-6xl ${imageSrc ? "md:grid md:grid-cols-2" : ""}`}>
        {imageSrc && (
          <SiteImage src={imageSrc} alt={imageAlt ?? ""} priority={first} sizes="(min-width: 768px) 50vw, 100vw" className="aspect-[3/2] w-full object-cover md:order-2 md:aspect-auto md:h-full md:max-h-[30rem] md:min-h-80" />
        )}
        <div className="grid min-w-0 content-center gap-4 px-4 py-9 md:py-16 md:pr-10">
          <H className="max-w-2xl text-3xl leading-tight font-bold text-balance break-words md:text-5xl">{heading}</H>
          {subheading && <p className="max-w-prose text-lg opacity-90">{subheading}</p>}
          {cta && (
            <p className="mt-2">
              <SiteLink href={cta.href} className="inline-flex min-h-12 items-center rounded-md bg-background px-6 font-semibold text-primary hover:bg-background/90 focus-visible:ring-3 focus-visible:ring-ring focus-visible:outline-none">
                {cta.label}
              </SiteLink>
            </p>
          )}
        </div>
      </div>
    </section>
  );
}
