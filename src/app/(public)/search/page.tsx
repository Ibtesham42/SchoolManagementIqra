import Link from "next/link";
import { formatDate } from "@/lib/format";
import { searchPublished, type PublicIndexEntry } from "@/modules/cms/cms.public";
import { getSchoolTimezone } from "@/modules/settings/settings.public";
import { NextSteps } from "@/components/public/next-steps";
import { PageHeading } from "@/components/public/page-heading";
import { SearchForm } from "@/components/public/search-form";
import { clip } from "../excerpt";
import { publicMetadata } from "../page-meta";

export const generateMetadata = () => publicMetadata({ path: "/search", title: "Search", index: false });

const KIND: Record<PublicIndexEntry["area"], string> = { Pages: "Page", Notices: "Notice", News: "News", Events: "Event", Gallery: "Photo album", Downloads: "PDF" };

/** Search over published titles and summaries (and the text of the school's pages). Drafts and ERP data are never included. */
export default async function SearchPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const raw = (await searchParams).q;
  const q = (Array.isArray(raw) ? raw[0] : raw)?.trim().slice(0, 80) ?? "";
  const [rows, tz] = await Promise.all([searchPublished(q), getSchoolTimezone()]);
  return (
    <>
      <PageHeading title="Search">
        <div className="mt-5">
          <SearchForm id="search-page" defaultValue={q} />
        </div>
      </PageHeading>
      <div className="mx-auto w-full max-w-6xl px-4 py-8 md:py-12">
        {q === "" ? (
          <p className="text-lg">Type a word from a notice, an event, a document or a page.</p>
        ) : rows.length === 0 ? (
          <NextSteps
            lead={`Nothing published matches “${q}”. Try one word, or a different spelling.`}
            links={[
              { href: "/notices", label: "All notices" },
              { href: "/downloads", label: "All downloads" },
              { href: "/contact", label: "Ask the school" },
            ]}
          />
        ) : (
          <>
            <h2 className="text-xl font-bold break-words">
              {rows.length === 40 ? "First 40 results" : rows.length === 1 ? "1 result" : `${rows.length} results`} for “{q}”
            </h2>
            <ul className="mt-3 max-w-3xl divide-y border-y">
              {rows.map((r) => (
                <li key={r.href} className="py-4">
                  <p className="text-sm text-muted-foreground">
                    {KIND[r.area]}
                    {r.area !== "Pages" && r.area !== "Downloads" && ` · ${formatDate(r.publishAt, tz)}`}
                  </p>
                  <h3 className="text-xl font-semibold break-words">
                    {r.area === "Downloads" ? (
                      <a href={r.href} className={RESULT}>
                        {r.title}
                      </a>
                    ) : (
                      <Link href={r.href} className={RESULT}>
                        {r.title}
                      </Link>
                    )}
                  </h3>
                  {r.text && <p className="break-words text-muted-foreground">{clip(r.text, 180)}</p>}
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
    </>
  );
}

const RESULT = "inline-flex min-h-11 items-center text-primary underline-offset-4 hover:underline focus-visible:ring-3 focus-visible:ring-ring focus-visible:outline-none";
