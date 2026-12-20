import { notFound } from "next/navigation";
import { requireAuth } from "@/lib/auth/context";
import { NotFoundError } from "@/lib/errors";
import { getPageForEdit } from "@/modules/cms/cms.service";
import { listPickableImages } from "@/modules/cms/cms-gallery.service";
import { isSectionType, SECTION_LABELS } from "@/modules/cms/sections";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ActionForm } from "@/components/erp/action-form";
import { NotPermitted } from "@/components/erp/not-permitted";
import { addSectionAction } from "../../../actions";
import { websiteAccess } from "../../../access";
import { BackLink } from "../../../back-link";
import { SectionFields } from "../../section-fields";

export const metadata = { title: "Add section" };

/** Phase 8B-M3 — a new section of the chosen type, added at the end of the page's draft. */
export default async function AddSectionPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const ctx = await requireAuth();
  if (!websiteAccess(ctx).edit) return <NotPermitted />;
  const [{ id }, sp] = await Promise.all([params, searchParams]);
  const type = typeof sp.type === "string" && isSectionType(sp.type) ? sp.type : null;
  if (!type) notFound();
  const [page, images] = await Promise.all([
    getPageForEdit(ctx, id).catch((e: unknown) => {
      if (e instanceof NotFoundError) notFound();
      throw e;
    }),
    type === "hero" ? listPickableImages(ctx) : Promise.resolve([]),
  ]);
  return (
    <div className="mx-auto grid max-w-3xl gap-4">
      <BackLink href={`/erp/website/pages/${encodeURIComponent(page.id)}`}>{page.title}</BackLink>
      <Card>
        <CardHeader>
          <CardTitle>
            <h1 className="text-xl">Add: {SECTION_LABELS[type]}</h1>
          </CardTitle>
          <CardDescription>Added at the end of “{page.title}” as a draft change.</CardDescription>
        </CardHeader>
        <CardContent>
          <ActionForm action={addSectionAction} submit="Add section" keep>
            <input type="hidden" name="pageId" value={page.id} />
            <input type="hidden" name="version" value={String(page.version)} />
            <input type="hidden" name="type" value={type} />
            <SectionFields type={type} images={images} />
          </ActionForm>
        </CardContent>
      </Card>
    </div>
  );
}
