import { SiteLink } from "../site-link";

export function CtaSection({ heading, text, cta }: { heading: string; text?: string; cta: { label: string; href: string } }) {
  return (
    <section className="bg-primary text-primary-foreground">
      <div className="mx-auto flex max-w-6xl flex-col items-start gap-4 px-4 py-10 md:flex-row md:items-center md:justify-between">
        <div>
          <h2 className="text-2xl font-semibold">{heading}</h2>
          {text && <p className="mt-2 opacity-90">{text}</p>}
        </div>
        <SiteLink href={cta.href} className="inline-flex min-h-11 shrink-0 items-center rounded-md bg-background px-5 font-medium text-foreground hover:bg-background/90 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none">
          {cta.label}
        </SiteLink>
      </div>
    </section>
  );
}
