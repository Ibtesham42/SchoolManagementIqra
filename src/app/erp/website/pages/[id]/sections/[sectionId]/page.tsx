import { notFound } from "next/navigation";
import { requireAuth } from "@/lib/auth/context";
import { NotFoundError } from "@/lib/errors";
import { getPageForEdit } from "@/modules/cms/cms.service";
import { listPickableImages } from "@/modules/cms/cms-gallery.service";
import { isSectionType, SECTION_LABELS } from "@/modules/cms/sections";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ActionForm } from "@/components/erp/action-form";
import { NotPermitted } from "@/components/erp/not-permitted";
import { updateSectionAction } from "../../../../actions";
import { websiteAccess } from "../../../../access";
import { BackLink } from "../../../../back-link";
import { Check } from "../../../../fields";
import { SectionFields } from "../../../section-fields";

export const metadata = { title: "Edit section" };

/** Phase 8B-M3 — edit one section of a page's draft (content and visibility). */
export default async function EditSectionPage({ params }: { params: Promise<{ id: string; sectionId: string }> }) {
  const ctx = await requireAuth();
  if (!websiteAccess(ctx).edit) return <NotPermitted />;
  const { id, sectionId } = await params;
  const page = await getPageForEdit(ctx, id).catch((e: unknown) => {
    if (e instanceof NotFoundError) notFound();
    throw e;
  });
  const section = page.sections.find((s) => s.id === sectionId);
  if (!section || !isSectionType(section.type)) notFound();
  const images = section.type === "hero" ? await listPickableImages(ctx) : [];
  const content = section.content && typeof section.content === "object" ? (section.content as Record<string, unknown>) : {};
  return (
    <div className="mx-auto grid max-w-3xl gap-4">
      <BackLink href={`/erp/website/pages/${encodeURIComponent(page.id)}`}>{page.title}</BackLink>
      <Card>
        <CardHeader>
          <CardTitle>
            <h1 className="text-xl">Edit: {SECTION_LABELS[section.type]}</h1>
          </CardTitle>
          <CardDescription>Saved in the draft of “{page.title}”. The website changes when the page is published.</CardDescription>
        </CardHeader>
        <CardContent>
          <ActionForm action={updateSectionAction} submit="Save section" keep>
            <input type="hidden" name="pageId" value={page.id} />
            <input type="hidden" name="version" value={String(page.version)} />
            <input type="hidden" name="sectionId" value={section.id} />
            <input type="hidden" name="type" value={section.type} />
            <SectionFields type={section.type} content={content} images={images} />
            <Check label="Show this section (unticked: kept in the draft, never published)" name="isVisible" defaultChecked={section.isVisible} />
          </ActionForm>
        </CardContent>
      </Card>
    </div>
  );
}
