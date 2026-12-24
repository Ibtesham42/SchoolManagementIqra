import { listPublishedAlbums } from "@/modules/cms/cms.public";
import { formatDateOnly } from "@/lib/format";
import { NextSteps } from "@/components/public/next-steps";
import { PageHeading } from "@/components/public/page-heading";
import { Pager, parsePublicPage } from "@/components/public/pager";
import { AlbumList } from "@/components/public/album-list";
import { fileSrc } from "../site-data";
import { publicMetadata } from "../page-meta";

export const generateMetadata = () => publicMetadata({ path: "/gallery", title: "Gallery" });

/** Phase 8C-M2 — public /gallery: published albums that have photos, 12 per page. */
export default async function GalleryPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const page = parsePublicPage((await searchParams).page);
  const { rows, hasMore } = await listPublishedAlbums(page);
  const albums = rows.map((a) => ({
    href: `/gallery/${encodeURIComponent(a.slug)}`,
    title: a.title,
    imageSrc: a.coverFileId ? fileSrc(a.coverFileId) : null,
    imageAlt: a.coverAlt ?? "",
    meta: [a.occasionOn ? formatDateOnly(a.occasionOn) : null, `${a.imageCount} photo${a.imageCount === 1 ? "" : "s"}`].filter((x): x is string => !!x).join(" · "),
  }));
  return (
    <>
      <PageHeading title="Gallery" />
      <div className="mx-auto grid w-full max-w-6xl grid-cols-1 gap-6 px-4 py-8 md:py-12">
        {albums.length === 0 && page === 1 ? <NextSteps lead="No photo albums have been published yet." links={[{ href: "/events", label: "Events" }, { href: "/news", label: "News" }]} /> : <AlbumList albums={albums} emptyText="There is nothing on this page." />}
        <Pager basePath="/gallery" page={page} hasMore={hasMore} />
      </div>
    </>
  );
}
