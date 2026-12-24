import { listPublishedDownloads } from "@/modules/cms/cms.public";
import { NextSteps } from "@/components/public/next-steps";
import { PageHeading } from "@/components/public/page-heading";
import { DownloadGroups } from "@/components/public/download-groups";
import { fileSrc, groupDownloads } from "../site-data";
import { publicMetadata } from "../page-meta";

export const generateMetadata = () => publicMetadata({ path: "/downloads", title: "Downloads" });

/** Phase 8C-M2 — public /downloads: every published PDF (at most 200, cached), grouped by category. */
export default async function DownloadsPage() {
  const rows = await listPublishedDownloads();
  const groups = groupDownloads(rows).map((g) => ({ category: g.category, rows: g.rows.map((d) => ({ href: fileSrc(d.fileId), title: d.title, description: d.description })) }));
  return (
    <>
      <PageHeading title="Downloads" />
      <div className="mx-auto grid w-full max-w-6xl grid-cols-1 gap-6 px-4 py-8 md:py-12">
        {groups.length === 0 ? <NextSteps lead="No documents have been published yet. The office can give you a printed form." links={[{ href: "/contact", label: "Contact the school" }, { href: "/notices", label: "Notices" }]} /> : <DownloadGroups groups={groups} />}
      </div>
    </>
  );
}
