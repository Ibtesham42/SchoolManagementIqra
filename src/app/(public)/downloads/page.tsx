import type { Metadata } from "next";
import { listPublishedDownloads } from "@/modules/cms/cms.public";
import { PageHeading } from "@/components/public/page-heading";
import { DownloadGroups } from "@/components/public/download-groups";
import { fileSrc, groupDownloads } from "../site-data";

export const metadata: Metadata = { title: "Downloads" };

/** Phase 8C-M2 — public /downloads: every published PDF (at most 200, cached), grouped by category. */
export default async function DownloadsPage() {
  const rows = await listPublishedDownloads();
  const groups = groupDownloads(rows).map((g) => ({ category: g.category, rows: g.rows.map((d) => ({ href: fileSrc(d.fileId), title: d.title, description: d.description })) }));
  return (
    <>
      <PageHeading title="Downloads" />
      <div className="mx-auto grid w-full max-w-6xl grid-cols-1 gap-6 px-4 py-8 md:py-12">
        <DownloadGroups groups={groups} />
      </div>
    </>
  );
}
