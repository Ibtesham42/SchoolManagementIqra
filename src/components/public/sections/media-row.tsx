import { SiteImage } from "../site-image";
import { SiteLink } from "../site-link";

/** One facility: its photo beside its text, the sides changing from one to the next. */
export function MediaRow({ heading, text, imageSrc, imageAlt, cta, flip }: { heading: string; text?: string; imageSrc?: string; imageAlt?: string; cta?: { label: string; href: string }; flip: boolean }) {
  return (
    <section>
      <div className={`mx-auto grid max-w-6xl grid-cols-1 items-center gap-5 px-4 py-6 md:py-9 ${imageSrc ? "md:grid-cols-2 md:gap-12" : ""}`}>
        {imageSrc && <SiteImage src={imageSrc} alt={imageAlt ?? ""} sizes="(min-width: 768px) 34rem, 100vw" className={`aspect-[3/2] w-full object-cover ${flip ? "md:order-2" : ""}`} />}
        <div className="max-w-prose min-w-0">
          <h2 className="text-2xl font-bold break-words text-primary md:text-[2rem]">{heading}</h2>
          {text && <p className="mt-2 text-lg break-words">{text}</p>}
          {cta && (
            <SiteLink href={cta.href} className="mt-2 inline-flex min-h-11 items-center font-semibold text-primary underline underline-offset-4 focus-visible:ring-3 focus-visible:ring-ring focus-visible:outline-none">
              {cta.label}
            </SiteLink>
          )}
        </div>
      </div>
    </section>
  );
}
