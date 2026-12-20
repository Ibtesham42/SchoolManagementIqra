import { Mail, MapPin, Phone } from "lucide-react";

export type ContactProfile = { name: string; addressLines: string[]; phones: string[]; email: string | null };

/** Phase 8C-M1 — the school's address, phones and email from settings (never hard-coded). Renders what is set. */
export function SchoolContact({ profile, className }: { profile: ContactProfile; className?: string }) {
  const { addressLines, phones, email } = profile;
  if (addressLines.length === 0 && phones.length === 0 && !email) return null;
  return (
    <ul className={className ?? "grid gap-3"}>
      {addressLines.length > 0 && (
        <li className="flex gap-3">
          <MapPin aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-primary" />
          <address className="not-italic">
            {addressLines.map((l) => (
              <span key={l} className="block">
                {l}
              </span>
            ))}
          </address>
        </li>
      )}
      {phones.map((p) => (
        <li key={p} className="flex items-center gap-3">
          <Phone aria-hidden="true" className="size-5 shrink-0 text-primary" />
          <a href={`tel:${p.replace(/[^\d+]/g, "")}`} className="inline-flex min-h-11 items-center underline-offset-4 hover:underline">
            {p}
          </a>
        </li>
      ))}
      {email && (
        <li className="flex items-center gap-3">
          <Mail aria-hidden="true" className="size-5 shrink-0 text-primary" />
          <a href={`mailto:${email}`} className="inline-flex min-h-11 items-center break-all underline-offset-4 hover:underline">
            {email}
          </a>
        </li>
      )}
    </ul>
  );
}
