import { ExternalLink, Mail, MapPin, Phone } from "lucide-react";
import { getPublishedPage } from "@/modules/cms/cms.public";
import { formStamp } from "@/modules/enquiries/enquiries.rules";
import { getSchoolProfilePublic, getWebsiteSettingsPublic } from "@/modules/settings/settings.public";
import { MapEmbed } from "@/components/public/map-embed";
import { PageHeading } from "@/components/public/page-heading";
import { EnquirySection } from "../admissions/enquiry-section";
import { cmsPageMetadata } from "../cms-page-view";
import { PageSections } from "../page-sections";
import { contactProfile } from "../site-data";

export const generateMetadata = () => cmsPageMetadata("contact", "Contact us");

const FOCUS = "focus-visible:ring-3 focus-visible:ring-ring focus-visible:outline-none";

/**
 * Public /contact: how to reach the school (settings), what the school published on this page, the admission enquiry form
 * and the map. Contact details that are not set are said to be missing, never made up.
 */
export default async function ContactPage() {
  const [page, profile, site] = await Promise.all([getPublishedPage("contact"), getSchoolProfilePublic(), getWebsiteSettingsPublic()]);
  const c = contactProfile(profile);
  // The details and the map are already part of this page, so a published "contact details" block is not repeated.
  const sections = (page?.sections ?? []).filter((s) => s.type !== "contact_details");
  const banner = sections[0]?.type === "hero";
  const mapQuery = c.addressLines.length > 0 ? encodeURIComponent([c.name, ...c.addressLines].join(", ")) : null;
  const nothing = c.phones.length === 0 && !c.email && c.addressLines.length === 0;
  return (
    <>
      {!banner && <PageHeading title={page?.title ?? "Contact us"} intro={page?.description} />}
      <PageSections sections={sections} />
      <div className="mx-auto grid w-full max-w-6xl grid-cols-1 gap-10 px-4 py-9 md:py-14 lg:grid-cols-[2fr_3fr] lg:gap-16">
        <section aria-labelledby="reach" className="grid min-w-0 grid-cols-1 content-start gap-6">
          <h2 id="reach" className="text-2xl font-bold text-primary md:text-[2rem]">
            {nothing ? "School office" : "Call, write or visit"}
          </h2>
          {nothing && <p className="max-w-prose">The school&apos;s phone number and address have not been added to the website yet. You can still send an admission enquiry with the form on this page.</p>}
          {c.phones.length > 0 && (
            <ul className="grid gap-3">
              {c.phones.map((p) => (
                <li key={p}>
                  <a href={`tel:${p.replace(/[^\d+]/g, "")}`} className={`flex min-h-14 items-center gap-3 bg-primary px-5 font-display text-xl font-semibold text-primary-foreground hover:bg-primary/90 sm:w-fit sm:pr-8 ${FOCUS}`}>
                    <Phone aria-hidden="true" className="size-5 shrink-0" />
                    <span className="sr-only">Call </span>
                    {p}
                  </a>
                </li>
              ))}
            </ul>
          )}
          {c.email && (
            <p className="flex items-start gap-3">
              <Mail aria-hidden="true" className="mt-3 size-5 shrink-0 text-primary" />
              <a href={`mailto:${c.email}`} className={`inline-flex min-h-11 items-center text-lg break-all text-primary underline underline-offset-4 ${FOCUS}`}>
                {c.email}
              </a>
            </p>
          )}
          {c.addressLines.length > 0 && (
            <div className="flex items-start gap-3">
              <MapPin aria-hidden="true" className="mt-1 size-5 shrink-0 text-primary" />
              <div>
                <address className="text-lg not-italic">
                  <span className="block font-semibold">{c.name}</span>
                  {c.addressLines.map((l) => (
                    <span key={l} className="block">
                      {l}
                    </span>
                  ))}
                </address>
                <a href={`https://www.google.com/maps/search/?api=1&query=${mapQuery}`} target="_blank" rel="noopener noreferrer" className={`mt-1 inline-flex min-h-11 items-center gap-2 font-medium text-primary underline underline-offset-4 ${FOCUS}`}>
                  Open in Google Maps
                  <ExternalLink aria-hidden="true" className="size-4" />
                  <span className="sr-only"> (opens in a new tab)</span>
                </a>
              </div>
            </div>
          )}
        </section>
        <EnquirySection compact stamp={formStamp()} heading="Ask about admission" text="Leave your number and the admission office will contact you." />
      </div>
      {site.mapEmbedUrl && (
        <section aria-label="Map" className="mx-auto w-full max-w-6xl px-4 pb-14">
          <MapEmbed src={site.mapEmbedUrl} title={`Map: ${c.name}`} />
        </section>
      )}
    </>
  );
}
