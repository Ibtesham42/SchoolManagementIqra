import Link from "next/link";
import { BadgeCheck, CalendarDays, FileDown, Images, Megaphone, NotebookPen, Phone, type LucideIcon } from "lucide-react";
import { EventList } from "./post-layouts";
import { PostList, type PostListItem } from "./post-list";
import { SchoolScene } from "./school-scene";
import { SiteImage } from "./site-image";
import { SectionShell } from "./sections/section-shell";

/** The opening of a published page, with a link to the rest. */
export type Excerpt = { title: string; text: string; href: string; imageSrc: string | null; imageAlt: string };
export type WelcomeHomeProps = {
  schoolName: string;
  place: string | null;
  phone: string | null;
  /** The cover of the newest published album, if there is one. */
  photo: { src: string; alt: string } | null;
  notices: PostListItem[];
  news: PostListItem[];
  events: PostListItem[];
  principal: Excerpt | null;
  about: Excerpt | null;
};

const MORE = "inline-flex min-h-11 items-center rounded-sm font-medium text-primary underline underline-offset-4 focus-visible:ring-3 focus-visible:ring-ring focus-visible:outline-none";

const BUTTON = "inline-flex min-h-12 items-center gap-2 rounded-md px-6 text-lg font-semibold focus-visible:ring-3 focus-visible:ring-ring focus-visible:outline-none";

/** What families come to the website for. Names pages only; says nothing about the school itself. */
const ERRANDS: { icon: LucideIcon; title: string; text: string; href: string }[] = [
  { icon: NotebookPen, title: "Ask about admission", text: "Fill a short form, the office contacts you", href: "/admissions" },
  { icon: Megaphone, title: "Read a notice", text: "Holidays, exams, meetings", href: "/notices" },
  { icon: CalendarDays, title: "See what's coming up", text: "Functions, sports, parent meetings", href: "/events" },
  { icon: FileDown, title: "Download a form", text: "Forms, lists and circulars in PDF", href: "/downloads" },
  { icon: Images, title: "Look at photos", text: "Albums from school days", href: "/gallery" },
  { icon: BadgeCheck, title: "Check a certificate", text: "Type the code printed on it", href: "/verify" },
];

/**
 * The home page until the school publishes its own (Website → Pages → Home). It is put together only from what is already
 * published and the school's settings; a part with nothing published is left out.
 */
export function WelcomeHome({ schoolName, place, phone, photo, notices, news, events, principal, about }: WelcomeHomeProps) {
  return (
    <>
      {photo ? (
        <PhotoHero schoolName={schoolName} place={place} phone={phone} photo={photo} />
      ) : (
        <DrawnHero schoolName={schoolName} place={place} phone={phone} />
      )}
      {notices.length > 0 && <NoticeBoard items={notices} />}
      {principal && <ExcerptSection excerpt={principal} />}
      {about && <ExcerptSection excerpt={about} />}
      <SectionShell heading="What do you need today?" label="Common pages">
        <ul className="grid gap-x-12 sm:grid-cols-2 lg:grid-cols-3">
          {ERRANDS.map(({ icon: Icon, title, text, href }) => (
            <li key={href} className="border-b">
              <Link href={href} className="group flex min-h-20 items-center gap-4 rounded-sm py-4 focus-visible:ring-3 focus-visible:ring-ring focus-visible:outline-none">
                <Icon aria-hidden="true" strokeWidth={1.75} className="size-8 shrink-0 text-primary" />
                <span className="min-w-0">
                  <span className="block font-display text-xl leading-tight font-semibold text-primary group-hover:underline group-hover:underline-offset-4">{title}</span>
                  <span className="block leading-snug text-muted-foreground">{text}</span>
                </span>
              </Link>
            </li>
          ))}
        </ul>
      </SectionShell>
      {(news.length > 0 || events.length > 0) && (
        <SectionShell heading="News and events" label="News and events" muted>
          <div className={`grid grid-cols-1 gap-10 ${events.length > 0 && news.length > 0 ? "lg:grid-cols-2 lg:gap-12" : ""}`}>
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
    <div className="grid min-w-0 grid-cols-1 content-start gap-3">
      {/* Not a heading level of its own: the items below are h3. */}
      <p className="text-lg font-semibold">{title}</p>
      {href === "/events" ? <EventList items={items} /> : <PostList items={items} emptyText="" />}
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
          <SiteImage src={e.imageSrc} alt={e.imageAlt} sizes="(min-width: 768px) 28rem, 100vw" className="aspect-[4/3] w-full object-cover object-top" />
        )}
        <div className="grid max-w-prose min-w-0 grid-cols-1 gap-3">
          <h2 className="text-2xl font-bold break-words text-primary md:text-[2rem]">{e.title}</h2>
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

/** The school's own photo across the page, uncovered; the name and the two things parents need stand below it. */
function PhotoHero({ schoolName, place, phone, photo }: { schoolName: string; place: string | null; phone: string | null; photo: { src: string; alt: string } }) {
  return (
    <section className="bg-sky-band">
      <SiteImage src={photo.src} alt={photo.alt} priority sizes="100vw" className="aspect-[4/3] w-full object-cover sm:aspect-[2/1] lg:aspect-auto lg:h-[min(62vh,38rem)]" />
      <div className="mx-auto flex max-w-6xl flex-col gap-5 px-4 py-7 md:py-9 lg:flex-row lg:items-center lg:justify-between lg:gap-12">
        <div className="min-w-0">
          <h1 className="text-[2.3rem] leading-[1.05] font-bold text-balance break-words text-primary md:text-5xl">{schoolName}</h1>
          {place && <p className="mt-2 text-xl">{place}</p>}
        </div>
        <HeroLinks phone={phone} />
      </div>
    </section>
  );
}

function HeroLinks({ phone }: { phone: string | null }) {
  return (
    <p className="flex shrink-0 flex-wrap gap-3">
      <Link href="/admissions#enquiry" className={`${BUTTON} bg-primary text-primary-foreground hover:bg-primary/90`}>
        Admission enquiry
      </Link>
      {phone ? (
        <a href={`tel:${phone.replace(/[^\d+]/g, "")}`} className={`${BUTTON} bg-background text-primary hover:bg-background/80`}>
          <Phone aria-hidden="true" className="size-4" /> {phone}
        </a>
      ) : (
        <Link href="/contact" className={`${BUTTON} bg-background text-primary hover:bg-background/80`}>
          Contact the office
        </Link>
      )}
    </p>
  );
}

/** Without a photo: the name on a morning sky, and the drawing across the full width below it. */
function DrawnHero({ schoolName, place, phone }: { schoolName: string; place: string | null; phone: string | null }) {
  return (
    <section className="overflow-hidden bg-sky-band">
      <div className="mx-auto grid max-w-6xl justify-items-start gap-5 px-4 pt-9 md:justify-items-center md:pt-12 md:text-center">
        <div>
          <h1 className="text-[2.6rem] leading-[1.05] font-bold text-balance break-words text-primary md:text-6xl">{schoolName}</h1>
          {place && <p className="mt-2 text-xl">{place}</p>}
        </div>
        <HeroLinks phone={phone} />
      </div>
      <SchoolScene schoolName={schoolName} className="mt-2 block h-64 w-full sm:h-80 md:-mt-4 md:h-[25rem]" />
    </section>
  );
}

/** The newest notices as sheets pinned to the board outside the office. */
function NoticeBoard({ items }: { items: PostListItem[] }) {
  return (
    <section className="on-navy bg-[#1f5a45] text-white">
      <div className="mx-auto grid max-w-6xl grid-cols-1 gap-6 px-4 py-9 md:py-14">
        <div className="flex flex-wrap items-baseline justify-between gap-x-6">
          <h2 className="text-2xl font-bold md:text-[2rem]">Notice board</h2>
          <Link href="/notices" className="inline-flex min-h-11 items-center rounded-sm font-semibold underline underline-offset-4 focus-visible:ring-3 focus-visible:ring-ring focus-visible:outline-none">
            See all notices
          </Link>
        </div>
        <ul className="grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
          {items.map((n, i) => (
            <li key={n.href} className={`relative bg-[#fffdf5] px-4 pt-8 pb-4 text-foreground shadow-[0_3px_0_rgb(0_0_0/0.22)] ${i % 2 ? "lg:rotate-[0.6deg]" : "lg:-rotate-[0.7deg]"}`}>
              <span aria-hidden="true" className="absolute top-2.5 left-1/2 size-3.5 -translate-x-1/2 rounded-full bg-[#d2452f] shadow-[1px_2px_0_rgb(0_0_0/0.25)]" />
              <p className="text-sm text-muted-foreground">
                <time dateTime={n.dateTime}>{n.dateLabel}</time>
                {n.pinned && " · Important"}
              </p>
              <h3 className="text-xl leading-tight font-semibold break-words">
                <Link href={n.href} className="inline-block py-2 text-primary underline-offset-4 after:absolute after:inset-0 hover:underline focus-visible:outline-none focus-visible:after:ring-3 focus-visible:after:ring-ring">
                  {n.title}
                </Link>
              </h3>
              {n.summary && <p className="line-clamp-3 break-words">{n.summary}</p>}
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
