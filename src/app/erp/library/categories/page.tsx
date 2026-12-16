import { requireAuth } from "@/lib/auth/context";
import { listCategories } from "@/modules/library/catalogue.service";
import { canManageLibrary, canReadLibrary } from "@/modules/library/library.policy";
import { Badge } from "@/components/ui/badge";
import { ConfirmAction } from "@/components/erp/confirm-action";
import { NotPermitted } from "@/components/erp/not-permitted";
import { PageHeader } from "@/components/erp/page-header";
import { setCategoryActiveAction } from "../actions";
import { CategoryCreateForm, CategoryRenameForm } from "../forms";
import { LibraryTabs } from "../library-tabs";

export const metadata = { title: "Library categories" };

/** Phase 7B-M2 (L1) — categories: add, rename, deactivate / reactivate. Never deleted (books keep their category). */
export default async function LibraryCategoriesPage() {
  const ctx = await requireAuth();
  if (!canReadLibrary(ctx)) return <NotPermitted />;
  const manage = canManageLibrary(ctx);
  const categories = await listCategories(ctx);

  return (
    <div className="mx-auto grid max-w-3xl gap-4">
      <PageHeader title="Library categories" description="Categories group the catalogue. A category that is no longer used can be deactivated; books keep it." />
      <LibraryTabs current="categories" manage={manage} />
      {manage && (
        <section aria-labelledby="cat-add" className="grid gap-2 rounded-xl border p-4">
          <h2 id="cat-add" className="font-semibold">
            Add a category
          </h2>
          <CategoryCreateForm />
        </section>
      )}
      {categories.length === 0 ? (
        <p className="text-sm text-muted-foreground">No categories yet.</p>
      ) : (
        <ul className="grid gap-2">
          {categories.map((c) => (
            <li key={c.id} className="grid gap-3 rounded-xl border p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-medium">{c.name}</span>
                <span className="flex items-center gap-2 text-sm text-muted-foreground">
                  {c.books} book{c.books === 1 ? "" : "s"}
                  <Badge variant={c.isActive ? "default" : "secondary"}>{c.isActive ? "In use" : "No longer in use"}</Badge>
                </span>
              </div>
              {manage && (
                <div className="grid gap-3 sm:grid-cols-[1fr_auto] sm:items-end">
                  <CategoryRenameForm id={c.id} version={c.version} name={c.name} />
                  <ConfirmAction
                    label={c.isActive ? "Deactivate" : "Use again"}
                    title={c.isActive ? `Deactivate “${c.name}”?` : `Use “${c.name}” again?`}
                    description={c.isActive ? "Books that have this category keep it, but new books can't be given it." : "The category can be given to books again."}
                    confirmLabel={c.isActive ? "Deactivate" : "Use again"}
                    action={setCategoryActiveAction}
                    fields={{ id: c.id, version: String(c.version), active: c.isActive ? "false" : "true" }}
                  />
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
