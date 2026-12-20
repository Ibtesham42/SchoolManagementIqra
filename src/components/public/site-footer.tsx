import Link from "next/link";
import { SchoolContact, type ContactProfile } from "./school-contact";
import type { SiteMenuItem } from "./site-header";
import { SiteLink } from "./site-link";

const LINK = "inline-flex min-h-11 items-center underline-offset-4 hover:underline";

/** Phase 8C-M1 — public footer: contact details, the CMS footer links, social links, document verification. */
export function SiteFooter({ profile, menu, social }: { profile: ContactProfile; menu: SiteMenuItem[]; social: { label: string; url: string }[] }) {
  const links = menu.flatMap((m) => [m, ...m.children]);
  return (
    <footer className="mt-auto border-t bg-muted/40">
      <div className="mx-auto grid max-w-6xl gap-8 px-4 py-8 text-sm sm:grid-cols-2 lg:grid-cols-3">
        <section aria-labelledby="footer-contact">
          <h2 id="footer-contact" className="mb-2 font-semibold">
            {profile.name}
          </h2>
          <SchoolContact profile={profile} />
        </section>
        {links.length > 0 && (
          <nav aria-labelledby="footer-links">
            <h2 id="footer-links" className="mb-2 font-semibold">
              Links
            </h2>
            <ul className="grid">
              {links.map((l) => (
                <li key={`${l.label}-${l.href}`}>
                  <SiteLink href={l.href} newTab={l.openInNewTab} className={LINK}>
                    {l.label}
                  </SiteLink>
                </li>
              ))}
            </ul>
          </nav>
        )}
        <div>
          {social.length > 0 && (
            <section aria-labelledby="footer-social" className="mb-4">
              <h2 id="footer-social" className="mb-2 font-semibold">
                Follow us
              </h2>
              <ul className="flex flex-wrap gap-x-4">
                {social.map((s) => (
                  <li key={s.label}>
                    <a href={s.url} target="_blank" rel="noopener noreferrer" className={LINK}>
                      {s.label}
                      <span className="sr-only"> (opens in a new tab)</span>
                    </a>
                  </li>
                ))}
              </ul>
            </section>
          )}
          <Link href="/verify" className={LINK}>
            Verify a certificate or document
          </Link>
        </div>
      </div>
    </footer>
  );
}
