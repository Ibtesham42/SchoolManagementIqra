import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { PostList, type PostListItem } from "./post-list";
import { SectionShell } from "./sections/section-shell";
import { HeroSection } from "./sections/hero-section";

/** The opening of a published page, with a link to the rest. */
export type Excerpt = { title: string; text: string; href: string; imageSrc: string | null; imageAlt: string };
export type WelcomeHomeProps = {
  schoolName: string;
  place: string | null;
  /** The cover of the newest published album, if there is one. */
  photo: { src: string; alt: string } | null;
  notices: PostListItem[];
  news: PostListItem[];
  events: PostListItem[];
  principal: Excerpt | null;
  about: Excerpt | null;
};

const MORE = "inline-flex min-h-11 items-center rounded-sm font-medium text-primary underline underline-offset-4 focus-visible:ring-3 focus-visible:ring-ring focus-visible:outline-none";

/** Every public page, by what a family is looking for. Names pages only; says nothing about the school itself. */
const DIRECTORY: { title: string; links: [label: string, href: string][] }[] = [
  { title: "Our school", links: [["About us", "/about"], ["Principal's message", "/principal-message"], ["History and vision", "/history-vision"], ["Our staff", "/staff"]] },
  { title: "Learning here", links: [["Academics", "/academics"], ["Facilities", "/facilities"], ["Admissions", "/admissions"], ["Photo gallery", "/gallery"]] },
  { title: "For families", links: [["Notices", "/notices"], ["Events", "/events"], ["News", "/news"], ["Forms and downloads", "/downloads"]] },
];

/**
 * The home page until the school publishes its own (Website → Pages → Home). It is put together only from what is already
 * published and the school's settings; a part with nothing published is left out.
 */
export function WelcomeHome({ schoolName, place, photo, notices, news, events, principal, about }: WelcomeHomeProps) {
  return (
    <>
      <HeroSection
        first
        heading={schoolName}
        subheading={place ?? undefined}
        imageSrc={photo?.src}
        imageAlt={photo?.alt}
        cta={{ label: "Admission enquiry", href: "/admissions#enquiry" }}
        aside={<QuickLinks />}
      />
      {notices.length > 0 && (
        <SectionShell heading="Notices" label="Notices" muted>
          <PostList items={notices} emptyText="" />
          <p>
            <Link href="/notices" className={MORE}>
              See all notices
            </Link>
          </p>
        </SectionShell>
      )}
      {principal && <ExcerptSection excerpt={principal} />}
      {about && <ExcerptSection excerpt={about} />}
      <SectionShell heading="Find your way around" label="Pages">
        <div className="grid gap-x-10 gap-y-8 sm:grid-cols-2 lg:grid-cols-3">
          {DIRECTORY.map((g) => (
            <div key={g.title}>
              <h3 className="border-b-2 border-primary pb-2 text-lg font-semibold">{g.title}</h3>
              <ul className="divide-y">
                {g.links.map(([label, href]) => (
                  <li key={href}>
                    <Link href={href} className="flex min-h-12 items-center hover:text-primary hover:underline hover:underline-offset-4 focus-visible:ring-3 focus-visible:ring-ring focus-visible:outline-none">
                      {label}
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      </SectionShell>
      {(news.length > 0 || events.length > 0) && (
        <SectionShell heading="News and events" label="News and events" muted>
          <div className="grid grid-cols-1 gap-10">
            {events.length > 0 && <Posts title="Coming up" items={events} href="/events" more="See all events" />}
            {news.length > 0 && <Posts title="Latest news" items={news} href="/news" more="See all news" />}
          </div>
        </SectionShell>
      )}
    </>
  );
}

function Posts({ title, items, href, more }: { title: string; items: PostListItem[]; href: string; more: string }) {
  return (
    <div className="grid grid-cols-1 gap-3">
      {/* Not a heading level of its own: the items below are h3. */}
      <p className="text-lg font-semibold">{title}</p>
      <PostList items={items} emptyText="" />
      <p>
        <Link href={href} className={MORE}>
          {more}
        </Link>
      </p>
    </div>
  );
}

function ExcerptSection({ excerpt: e }: { excerpt: Excerpt }) {
  return (
    <SectionShell label={e.title}>
      <div className={e.imageSrc ? "grid items-center gap-6 md:grid-cols-[2fr_3fr] md:gap-12" : undefined}>
        {e.imageSrc && (
          // eslint-disable-next-line @next/next/no-img-element -- PUBLIC cms image through the gated file route
          <img src={e.imageSrc} alt={e.imageAlt} className="aspect-[4/3] w-full rounded-md object-cover" loading="lazy" />
        )}
        <div className="grid max-w-prose min-w-0 grid-cols-1 gap-3">
          <h2 className="text-2xl font-bold break-words text-primary md:text-[1.75rem]">{e.title}</h2>
          <p className="text-[1.0625rem] leading-relaxed break-words">{e.text}</p>
          <p>
            <Link href={e.href} className={MORE}>
              Read more<span className="sr-only">: {e.title}</span>
            </Link>
          </p>
        </div>
      </div>
    </SectionShell>
  );
}

function QuickLinks() {
  const links: [string, string][] = [
    ["Read the latest notices", "/notices"],
    ["See upcoming events", "/events"],
    ["Get forms and documents", "/downloads"],
    ["Contact the school office", "/contact"],
  ];
  return (
    <nav aria-label="Quick links" className="px-4 pb-9 md:self-center md:py-16 md:pl-10">
      <ul className="divide-y divide-white/20 border-y border-white/20">
        {links.map(([label, href]) => (
          <li key={href}>
            <Link href={href} className="flex min-h-13 items-center justify-between gap-3 px-1 hover:bg-white/10 focus-visible:ring-3 focus-visible:ring-ring focus-visible:outline-none">
              {label}
              <ArrowRight aria-hidden="true" className="size-4 shrink-0 text-site-accent" />
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}
