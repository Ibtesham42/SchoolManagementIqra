import Link from "next/link";
import { notFound } from "next/navigation";
import { requireAuth } from "@/lib/auth/context";
import { NotFoundError } from "@/lib/errors";
import { formatDateOnly, todayInTimeZone } from "@/lib/format";
import { getBook, listCategories } from "@/modules/library/catalogue.service";
import { PATH_ID } from "@/modules/library/library.schemas";
import { canManageLibrary, canReadLibrary } from "@/modules/library/library.policy";
import { getSchoolTimezone } from "@/modules/settings/settings.public";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ConfirmAction } from "@/components/erp/confirm-action";
import { NotPermitted } from "@/components/erp/not-permitted";
import { PageHeader } from "@/components/erp/page-header";
import { removeBookAction } from "../../actions";
import { AddCopiesForm, BookForm, CopyEditForm, CopyStatusForm } from "../../forms";
import { COPY_SOURCE_LABEL, COPY_STATUS_LABEL } from "../../labels";

export const metadata = { title: "Book" };

/** Phase 7B-M2 — one title: details, its copies (accession numbers, status), and for library.manage the edit forms. */
export default async function BookPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const ctx = await requireAuth();
  if (!canReadLibrary(ctx)) return <NotPermitted />;
  const { id } = await params;
  if (!PATH_ID.test(id)) notFound();
  const book = await getBook(ctx, id).catch((e: unknown) => {
    if (e instanceof NotFoundError) notFound();
    throw e;
  });
  const manage = canManageLibrary(ctx);
  const added = (await searchParams).added === "1";
  const today = todayInTimeZone(await getSchoolTimezone());
  const categories = manage ? (await listCategories(ctx)).filter((c) => c.isActive || c.id === book.category.id) : [];
  const live = book.copies.filter((c) => c.status !== "WITHDRAWN");
  const facts: [string, string | null][] = [
    ["Author(s)", book.authors],
    ["Category", book.category.isActive ? book.category.name : `${book.category.name} (no longer in use)`],
    ["ISBN", book.isbn],
    ["Publisher", book.publisher],
    ["Edition", book.edition],
    ["Year", book.publishedYear === null ? null : String(book.publishedYear)],
    ["Language", book.language],
    ["Call number", book.callNo],
  ];

  return (
    <div className="mx-auto grid max-w-5xl gap-6">
      <PageHeader title={book.title} description={`${live.length} cop${live.length === 1 ? "y" : "ies"}, ${live.filter((c) => c.status === "AVAILABLE").length} available.`} />
      <p className="text-sm">
        <Link href="/erp/library" className="inline-flex min-h-11 items-center underline">
          Back to the catalogue
        </Link>
      </p>
      {added && (
        <p role="status" className="text-sm">
          Book added. Now add its copies below.
        </p>
      )}
      <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
        {facts
          .filter(([, v]) => v)
          .map(([k, v]) => (
            <div key={k} className="grid gap-0.5">
              <dt className="text-muted-foreground">{k}</dt>
              <dd>{v}</dd>
            </div>
          ))}
      </dl>

      <section aria-labelledby="copies" className="grid gap-3">
        <h2 id="copies" className="text-lg font-semibold">
          Copies
        </h2>
        {book.copies.length === 0 ? (
          <p className="text-sm text-muted-foreground">No copies yet.</p>
        ) : manage ? (
          <ul className="grid gap-2">
            {book.copies.map((c) => (
              <li key={c.id}>
                <details className="rounded-xl border p-4">
                  <summary className="flex min-h-11 cursor-pointer flex-wrap items-center justify-between gap-2">
                    <span className="font-mono font-medium">{c.accessionNo}</span>
                    <span className="flex items-center gap-2 text-sm text-muted-foreground">
                      {COPY_SOURCE_LABEL[c.source]}
                      {c.price ? ` · ₹${c.price}` : ""}
                      <Badge variant={c.status === "AVAILABLE" ? "default" : "secondary"}>{COPY_STATUS_LABEL[c.status]}</Badge>
                    </span>
                  </summary>
                  <div className="mt-3 grid gap-4">
                    {c.withdrawnReason && <p className="text-sm">Withdrawn: {c.withdrawnReason}</p>}
                    <CopyEditForm today={today} copy={{ id: c.id, version: c.version, acquiredOn: c.acquiredOn ? c.acquiredOn.toISOString().slice(0, 10) : "", source: c.source, price: c.price ?? "" }} />
                    {c.status !== "ISSUED" && <CopyStatusForm id={c.id} version={c.version} status={c.status} />}
                  </div>
                </details>
              </li>
            ))}
          </ul>
        ) : (
          <>
            <ul className="grid gap-2 md:hidden">
              {book.copies.map((c) => (
                <li key={c.id} className="flex min-h-11 items-center justify-between gap-2 rounded-xl border p-4">
                  <span className="font-mono">{c.accessionNo}</span>
                  <Badge variant={c.status === "AVAILABLE" ? "default" : "secondary"}>{COPY_STATUS_LABEL[c.status]}</Badge>
                </li>
              ))}
            </ul>
            <div className="hidden md:block">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Accession no.</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead>Acquired</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {book.copies.map((c) => (
                    <TableRow key={c.id}>
                      <TableCell className="font-mono">{c.accessionNo}</TableCell>
                      <TableCell>{COPY_STATUS_LABEL[c.status]}</TableCell>
                      <TableCell>{c.acquiredOn ? formatDateOnly(c.acquiredOn) : "—"}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          </>
        )}
      </section>

      {manage && (
        <>
          <section aria-labelledby="add-copies" className="grid gap-3 rounded-xl border p-4">
            <h2 id="add-copies" className="text-lg font-semibold">
              Add copies
            </h2>
            <AddCopiesForm bookId={book.id} today={today} />
          </section>
          <section aria-labelledby="edit-book" className="grid gap-3 rounded-xl border p-4">
            <h2 id="edit-book" className="text-lg font-semibold">
              Edit details
            </h2>
            <BookForm
              categories={categories}
              defaults={{
                id: book.id,
                version: book.version,
                title: book.title,
                authors: book.authors,
                publisher: book.publisher ?? "",
                edition: book.edition ?? "",
                publishedYear: book.publishedYear === null ? "" : String(book.publishedYear),
                isbn: book.isbn ?? "",
                language: book.language ?? "",
                callNo: book.callNo ?? "",
                categoryId: book.category.id,
              }}
            />
          </section>
          {live.length === 0 && (
            <ConfirmAction
              label="Remove book"
              title={`Remove “${book.title}”?`}
              description="Only for a title added by mistake. A book whose copies have ever been lent stays in the catalogue."
              confirmLabel="Remove"
              variant="destructive"
              action={removeBookAction}
              fields={{ id: book.id, version: String(book.version) }}
            />
          )}
        </>
      )}
    </div>
  );
}
