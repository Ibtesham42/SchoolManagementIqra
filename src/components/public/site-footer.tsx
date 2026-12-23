import Link from "next/link";
import { SchoolContact, type ContactProfile } from "./school-contact";
import type { SiteMenuItem } from "./site-header";
import { SiteLink } from "./site-link";

const LINK = "inline-flex min-h-11 items-center rounded-sm underline-offset-4 hover:underline focus-visible:ring-3 focus-visible:ring-ring focus-visible:outline-none";
const TITLE = "mb-2 font-sans text-base font-semibold";

/** Phase 8C-M1 — public footer: contact details, the CMS footer links, social links, document verification, staff sign-in. */
export function SiteFooter({ profile, menu, social }: { profile: ContactProfile; menu: SiteMenuItem[]; social: { label: string; url: string }[] }) {
  const links = menu.flatMap((m) => [m, ...m.children]);
  return (
    <footer className="on-navy mt-auto bg-primary text-primary-foreground">
      <div className="mx-auto grid max-w-6xl gap-8 px-4 py-10 text-[0.95rem] sm:grid-cols-2 lg:grid-cols-[1.2fr_1.3fr_1fr]">
        <section aria-labelledby="footer-contact">
          <h2 id="footer-contact" className="mb-3 text-xl font-bold break-words">
            {profile.name}
          </h2>
          <SchoolContact profile={profile} />
        </section>
        {links.length > 0 && (
          <nav aria-labelledby="footer-links">
            <h2 id="footer-links" className={TITLE}>
              On this website
            </h2>
            <ul className="grid grid-cols-2 gap-x-6">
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
              <h2 id="footer-social" className={TITLE}>
                Follow us
              </h2>
              <ul className="flex flex-wrap gap-x-5">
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
          <h2 className={TITLE}>Services</h2>
          <ul className="grid">
            <li>
              <Link href="/verify" className={LINK}>
                Verify a certificate or document
              </Link>
            </li>
            <li>
              <Link href="/admin/login" className={LINK}>
                Admin login
              </Link>
            </li>
          </ul>
        </div>
      </div>
    </footer>
  );
}
