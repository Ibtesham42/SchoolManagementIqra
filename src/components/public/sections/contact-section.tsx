import { ExternalLink } from "lucide-react";
import { MapEmbed } from "../map-embed";
import { SchoolContact, type ContactProfile } from "../school-contact";
import { SectionShell } from "./section-shell";

/**
 * Contact details from settings, and the map when the section asks for it and an embed address is set (P8-O3). The
 * "Open in Google Maps" link is a search for the text address, so it works even where the embed can't load.
 */
export function ContactSection({ heading, profile, mapSrc }: { heading?: string; profile: ContactProfile; mapSrc: string | null }) {
  const query = profile.addressLines.length > 0 ? [profile.name, ...profile.addressLines].join(", ") : null;
  return (
    <SectionShell heading={heading} label="Contact">
      <div className={mapSrc ? "grid gap-6 md:grid-cols-2" : "grid gap-6"}>
        <div className="grid content-start gap-4">
          <SchoolContact profile={profile} />
          {query && (
            <p>
              <a href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(query)}`} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center gap-2 font-medium text-primary underline-offset-4 hover:underline">
                <ExternalLink aria-hidden="true" className="size-4" /> Open in Google Maps<span className="sr-only"> (opens in a new tab)</span>
              </a>
            </p>
          )}
        </div>
        {mapSrc && <MapEmbed src={mapSrc} title={`Map: ${profile.name}`} />}
      </div>
    </SectionShell>
  );
}
