import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getPublishedAlbum } from "@/modules/cms/cms.public";
import { formatDateOnly } from "@/lib/format";
import { PageHeading } from "@/components/public/page-heading";
import { PhotoGrid } from "@/components/public/photo-grid";
import { publicMetadata } from "../../page-meta";
import { fileSrc } from "../../site-data";

type Props = { params: Promise<{ slug: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const album = await getPublishedAlbum((await params).slug);
  if (!album) return { title: "Gallery" };
  return publicMetadata({ path: `/gallery/${album.slug}`, title: album.title, description: album.description, image: album.images[0] ? fileSrc(album.images[0].fileId) : null });
}

/** Phase 8C-M2 — one published album at /gallery/<slug>; unpublished or unknown → 404. */
export default async function AlbumPage({ params }: Props) {
  const album = await getPublishedAlbum((await params).slug);
  if (!album) notFound();
  return (
    <>
      <PageHeading title={album.title} intro={album.description}>
        {album.occasionOn && <p className="mt-2 text-sm text-muted-foreground">{formatDateOnly(album.occasionOn)}</p>}
      </PageHeading>
      <div className="mx-auto grid w-full max-w-6xl grid-cols-1 gap-6 px-4 py-8 md:py-12">
        <PhotoGrid photos={album.images.map((i) => ({ src: fileSrc(i.fileId), alt: i.altText, caption: i.caption }))} />
        <p>
          <Link href="/gallery" className="inline-flex min-h-11 items-center font-medium text-primary underline underline-offset-4">
            All albums
          </Link>
        </p>
      </div>
    </>
  );
}
