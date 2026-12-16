import Link from "next/link";
import { requireAuth } from "@/lib/auth/context";
import { listCategories } from "@/modules/library/catalogue.service";
import { canManageLibrary } from "@/modules/library/library.policy";
import { NotPermitted } from "@/components/erp/not-permitted";
import { PageHeader } from "@/components/erp/page-header";
import { BookForm } from "../../forms";

export const metadata = { title: "Add book" };

/** Phase 7B-M2 — add a title; copies (with accession numbers) are added on the book's page. */
export default async function NewBookPage() {
  const ctx = await requireAuth();
  if (!canManageLibrary(ctx)) return <NotPermitted />;
  const categories = (await listCategories(ctx)).filter((c) => c.isActive);
  return (
    <div className="mx-auto grid max-w-3xl gap-4">
      <PageHeader title="Add book" description="Add the title first; then add its copies with their accession numbers." />
      {categories.length === 0 ? (
        <p className="text-sm">
          There are no categories in use.{" "}
          <Link href="/erp/library/categories" className="underline">
            Add a category first
          </Link>
          .
        </p>
      ) : (
        <BookForm categories={categories} defaults={{ title: "", authors: "", publisher: "", edition: "", publishedYear: "", isbn: "", language: "", callNo: "", categoryId: "" }} />
      )}
    </div>
  );
}
