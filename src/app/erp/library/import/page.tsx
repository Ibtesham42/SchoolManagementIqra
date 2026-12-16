import { requireAuth } from "@/lib/auth/context";
import { LIBRARY_TEMPLATE_MESSAGES } from "@/lib/http/export-errors";
import { canManageLibrary } from "@/modules/library/library.policy";
import { Button } from "@/components/ui/button";
import { NotPermitted } from "@/components/erp/not-permitted";
import { PageHeader } from "@/components/erp/page-header";
import { CatalogueImportForm } from "../forms";
import { LibraryTabs } from "../library-tabs";

export const metadata = { title: "Import catalogue" };

/** Phase 7B-M2 (O14) — import the existing (legacy) catalogue: one row per physical copy; accession numbers kept as written. */
export default async function LibraryImportPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const ctx = await requireAuth();
  if (!canManageLibrary(ctx)) return <NotPermitted />;
  const code = (await searchParams).template;
  const templateError = typeof code === "string" && code in LIBRARY_TEMPLATE_MESSAGES ? LIBRARY_TEMPLATE_MESSAGES[code as keyof typeof LIBRARY_TEMPLATE_MESSAGES] : null;

  return (
    <div className="mx-auto grid max-w-3xl gap-4">
      <PageHeader title="Import catalogue" description="Bring in the books the library already has, with the accession numbers written on them." />
      <LibraryTabs current="import" manage />
      <ol className="grid list-decimal gap-1 pl-5 text-sm">
        <li>Add the categories first (Categories tab). The import never creates a category.</li>
        <li>Download the template and fill in one row per copy. Copies of the same book share the ISBN (or the title and authors).</li>
        <li>Write each copy&apos;s accession number exactly as on the book. Leave it blank to number the copy automatically.</li>
        <li>Check the file, fix any rows it reports, then import. Up to 500 rows per file; nothing is saved unless every row is correct.</li>
      </ol>
      <div className="flex flex-col gap-2 sm:flex-row">
        {(["xlsx", "csv"] as const).map((format) => (
          <form key={format} method="post" action="/api/v1/library/catalogue/template">
            <input type="hidden" name="format" value={format} />
            <Button type="submit" variant="outline" className="min-h-11 w-full sm:w-fit">
              Template ({format.toUpperCase()})
            </Button>
          </form>
        ))}
      </div>
      {templateError && (
        <p role="alert" className="text-sm text-destructive">
          {templateError}
        </p>
      )}
      <CatalogueImportForm />
    </div>
  );
}
