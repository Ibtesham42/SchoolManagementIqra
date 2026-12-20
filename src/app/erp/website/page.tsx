import Link from "next/link";
import { FileText, Images, LayoutTemplate, ListTree, MapPin, Megaphone, Newspaper, CalendarDays } from "lucide-react";
import { requireAuth } from "@/lib/auth/context";
import { Card, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { NotPermitted } from "@/components/erp/not-permitted";
import { PageHeader } from "@/components/erp/page-header";
import { websiteAccess } from "./access";

export const metadata = { title: "Website" };

const AREAS = [
  { href: "/erp/website/pages", label: "Pages", text: "Home, About, Academics, Admissions, Contact: sections, order, publishing.", icon: LayoutTemplate },
  { href: "/erp/website/posts?kind=NOTICE", label: "Notices", text: "Public notices with a display period.", icon: Megaphone },
  { href: "/erp/website/posts?kind=NEWS", label: "News", text: "School news with an optional image.", icon: Newspaper },
  { href: "/erp/website/posts?kind=EVENT", label: "Events", text: "Upcoming events with date, time and place.", icon: CalendarDays },
  { href: "/erp/website/downloads", label: "Downloads", text: "PDFs for visitors: prospectus, forms, lists.", icon: FileText },
  { href: "/erp/website/gallery", label: "Gallery", text: "Photo albums. Every photo needs a description.", icon: Images },
  { href: "/erp/website/menus", label: "Menus", text: "Header and footer links.", icon: ListTree },
  { href: "/erp/website/settings", label: "Map and social links", text: "The contact-page map and the footer's social links.", icon: MapPin },
] as const;

/** Phase 8B-M3 — the website content hub. Nothing reaches the public site until someone with publishing rights publishes it. */
export default async function WebsitePage() {
  const ctx = await requireAuth();
  const a = websiteAccess(ctx);
  if (!a.read) return <NotPermitted />;
  const role = a.edit && a.publish ? "You can edit and publish." : a.publish ? "You can review and publish; editing is done by the website editors." : a.edit ? "You can prepare drafts; someone with publishing rights puts them on the website." : "You can view the website content.";
  return (
    <div className="grid gap-4">
      <PageHeader title="Website" description={`Content of the public school website. Drafts are never shown to visitors. ${role}`} />
      <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {AREAS.map(({ href, label, text, icon: Icon }) => (
          <li key={href}>
            <Link href={href} className="block h-full rounded-xl focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none">
              <Card className="h-full transition-colors hover:bg-muted/50">
                <CardHeader>
                  <CardTitle className="flex items-center gap-2">
                    <Icon className="size-5" aria-hidden="true" />
                    <h2 className="text-base">{label}</h2>
                  </CardTitle>
                  <CardDescription>{text}</CardDescription>
                </CardHeader>
              </Card>
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
