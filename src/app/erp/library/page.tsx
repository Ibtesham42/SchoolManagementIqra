import Link from "next/link";
import { Plus } from "lucide-react";
import { requireAuth } from "@/lib/auth/context";
import { catalogueFilterSchema } from "@/modules/library/library.schemas";
import { listBooks, listCategories } from "@/modules/library/catalogue.service";
import { canManageLibrary, canReadLibrary } from "@/modules/library/library.policy";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { NotPermitted } from "@/components/erp/not-permitted";
import { PageHeader } from "@/components/erp/page-header";
import { LibraryTabs } from "./library-tabs";

export const metadata = { title: "Library" };

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

/** Phase 7B-M2 — the catalogue: search (title, author, ISBN, call or accession number), category filter, 25 per page. */
export default async function LibraryPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const ctx = await requireAuth();
  if (!canReadLibrary(ctx)) return <NotPermitted />;
  const sp = await searchParams;
  const parsed = catalogueFilterSchema.safeParse({ q: one(sp.q) ?? "", category: one(sp.category) ?? "", page: one(sp.page) ?? "1" });
  const filter = parsed.success ? parsed.data : { q: "", category: "", page: 1 };
  const [result, categories] = await Promise.all([listBooks(ctx, filter), listCategories(ctx)]);
  const manage = canManageLibrary(ctx);
  const pages = Math.max(1, Math.ceil(result.total / result.pageSize));
  const pageHref = (p: number) => `/erp/library?${new URLSearchParams({ ...(filter.q ? { q: filter.q } : {}), ...(filter.category ? { category: filter.category } : {}), page: String(p) })}`;
  const href = (id: string) => `/erp/library/books/${encodeURIComponent(id)}`;
  const avail = (c: { AVAILABLE: number; ISSUED: number; LOST: number; DAMAGED: number; WITHDRAWN: number }) => `${c.AVAILABLE} of ${c.AVAILABLE + c.ISSUED + c.LOST + c.DAMAGED} available`;

  return (
    <div className="mx-auto grid max-w-5xl gap-4">
      <PageHeader
        title="Library"
        description={`${result.total} book${result.total === 1 ? "" : "s"}${filter.q || filter.category ? " found" : " in the catalogue"}.`}
        actions={
          manage ? (
            <Button asChild className="min-h-11">
              <Link href="/erp/library/books/new">
                <Plus aria-hidden="true" /> Add book
              </Link>
            </Button>
          ) : undefined
        }
      />
      <LibraryTabs current="catalogue" manage={manage} />
      {one(sp.removed) === "1" && (
        <p role="status" className="text-sm">
          Book removed from the catalogue.
        </p>
      )}
      <form method="get" className="grid gap-3 sm:grid-cols-[1fr_14rem_auto] sm:items-end">
        <div className="grid gap-1.5">
          <Label htmlFor="lib-q">Search</Label>
          <Input id="lib-q" name="q" defaultValue={filter.q} maxLength={100} placeholder="Title, author, ISBN or accession number" className="min-h-11" />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="lib-cat">Category</Label>
          <select id="lib-cat" name="category" defaultValue={filter.category} className="h-11 w-full rounded-lg border border-input bg-background px-3 text-base sm:text-sm">
            <option value="">All categories</option>
            {categories.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
                {c.isActive ? "" : " (no longer in use)"}
              </option>
            ))}
          </select>
        </div>
        <Button type="submit" variant="outline" className="min-h-11">
          Search
        </Button>
      </form>
      {result.rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          {filter.q || filter.category ? "No books match." : manage ? (categories.length === 0 ? "No books yet. Add the library's categories first, then the books." : "No books yet. Add a book, or import the existing catalogue.") : "No books yet."}
        </p>
      ) : (
        <>
          <ul className="grid gap-2 md:hidden">
            {result.rows.map((b) => (
              <li key={b.id}>
                <Link href={href(b.id)} className="grid min-h-11 gap-1 rounded-xl border bg-background p-4 active:bg-muted">
                  <span className="font-medium">{b.title}</span>
                  <span className="text-sm">{b.authors}</span>
                  <span className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
                    <Badge variant="secondary">{b.category.name}</Badge>
                    {avail(b.copies)}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
          <div className="hidden md:block">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Title</TableHead>
                  <TableHead>Author(s)</TableHead>
                  <TableHead>Category</TableHead>
                  <TableHead>Call no.</TableHead>
                  <TableHead className="text-right">Copies</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {result.rows.map((b) => (
                  <TableRow key={b.id}>
                    <TableCell>
                      <Link href={href(b.id)} className="pointer-coarse:inline-flex pointer-coarse:min-h-11 pointer-coarse:min-w-11 pointer-coarse:items-center font-medium underline-offset-4 hover:underline">
                        {b.title}
                      </Link>
                    </TableCell>
                    <TableCell>{b.authors}</TableCell>
                    <TableCell>{b.category.name}</TableCell>
                    <TableCell className="font-mono text-sm">{b.callNo ?? "—"}</TableCell>
                    <TableCell className="text-right">{avail(b.copies)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
          {pages > 1 && (
            <nav aria-label="Pages" className="flex items-center justify-between gap-2 text-sm">
              {filter.page > 1 ? (
                <Link href={pageHref(filter.page - 1)} className="inline-flex min-h-11 items-center underline">
                  Previous
                </Link>
              ) : (
                <span />
              )}
              <span>
                Page {filter.page} of {pages}
              </span>
              {filter.page < pages ? (
                <Link href={pageHref(filter.page + 1)} className="inline-flex min-h-11 items-center underline">
                  Next
                </Link>
              ) : (
                <span />
              )}
            </nav>
          )}
        </>
      )}
    </div>
  );
}
