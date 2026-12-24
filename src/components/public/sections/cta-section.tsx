import { SiteLink } from "../site-link";

export function CtaSection({ heading, text, cta }: { heading: string; text?: string; cta: { label: string; href: string } }) {
  return (
    <section className="bg-site-accent text-foreground">
      <div className="mx-auto flex max-w-6xl flex-col items-start gap-5 px-4 py-9 md:flex-row md:items-center md:justify-between md:py-12">
        <div className="min-w-0">
          <h2 className="text-2xl font-bold text-balance break-words md:text-[2rem]">{heading}</h2>
          {text && <p className="mt-2 max-w-prose break-words">{text}</p>}
        </div>
        <SiteLink href={cta.href} className="inline-flex min-h-12 shrink-0 items-center rounded-md bg-primary px-6 font-semibold text-primary-foreground hover:bg-primary/90 focus-visible:ring-3 focus-visible:ring-ring focus-visible:outline-none">
          {cta.label}
        </SiteLink>
      </div>
    </section>
  );
}
