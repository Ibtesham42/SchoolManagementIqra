"use client";

import { startTransition, useActionState, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { FormStatus, SelectField, SubmitButton, TextField } from "@/components/erp/form";
import { Label } from "@/components/ui/label";
import { initialState } from "@/lib/action-state";
import {
  addCopiesAction,
  catalogueImportAction,
  createBookAction,
  createCategoryAction,
  renameCategoryAction,
  setCopyStatusAction,
  updateBookAction,
  updateCopyAction,
  type CatalogueImportState,
} from "./actions";
import { COPY_SOURCE_LABEL } from "./labels";

const TEXTAREA = "min-h-24 w-full rounded-lg border border-input bg-background px-3 py-2 text-base sm:text-sm";
const SOURCES = Object.entries(COPY_SOURCE_LABEL).map(([value, label]) => ({ value, label }));

// ─── Categories ──────────────────────────────────────────────────────────────────────────────────────────────────
export function CategoryCreateForm() {
  const [state, action] = useActionState(createCategoryAction, initialState);
  return (
    <form action={action} className="grid gap-3 sm:grid-cols-[1fr_auto] sm:items-end">
      <TextField id="cat-new" label="New category" name="name" maxLength={80} required hint="For example Fiction, Reference, Science." error={state.fieldErrors?.name} />
      <SubmitButton className="w-full sm:w-fit">Add category</SubmitButton>
      <div className="sm:col-span-2">
        <FormStatus state={state} />
      </div>
    </form>
  );
}

export function CategoryRenameForm({ id, version, name }: { id: string; version: number; name: string }) {
  const [state, action] = useActionState(renameCategoryAction, initialState);
  return (
    <form action={action} className="grid gap-2 sm:grid-cols-[1fr_auto] sm:items-end">
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="version" value={String(version)} />
      <TextField id={`cat-${id}`} label="Name" name="name" defaultValue={name} maxLength={80} required error={state.fieldErrors?.name} />
      <SubmitButton variant="outline" className="w-full sm:w-fit">
        Rename
      </SubmitButton>
      <div className="sm:col-span-2">
        <FormStatus state={state} />
      </div>
    </form>
  );
}

// ─── Books ───────────────────────────────────────────────────────────────────────────────────────────────────────
export interface BookFormDefaults {
  id?: string;
  version?: number;
  title: string;
  authors: string;
  publisher: string;
  edition: string;
  publishedYear: string;
  isbn: string;
  language: string;
  callNo: string;
  categoryId: string;
}

/** Add (no id) or edit a book. `categories`: active ones, plus the book's own category even if deactivated (L1). */
export function BookForm({ defaults, categories }: { defaults: BookFormDefaults; categories: { id: string; name: string; isActive: boolean }[] }) {
  const editing = Boolean(defaults.id);
  const [state, action] = useActionState(editing ? updateBookAction : createBookAction, initialState);
  const [v, setV] = useState(defaults);
  const set = (k: keyof BookFormDefaults) => (e: { target: { value: string } }) => setV((x) => ({ ...x, [k]: e.target.value }));
  const fe = state.fieldErrors ?? {};
  const options = [
    ...(v.categoryId === "" ? [{ value: "", label: "Choose a category" }] : []),
    ...categories.map((c) => ({ value: c.id, label: c.isActive ? c.name : `${c.name} (no longer in use)` })),
  ];
  return (
    <form action={action} className="grid gap-4">
      {editing && (
        <>
          <input type="hidden" name="id" value={defaults.id} />
          <input type="hidden" name="version" value={String(defaults.version)} />
        </>
      )}
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="sm:col-span-2">
          <TextField id="b-title" label="Title" name="title" value={v.title} onChange={set("title")} maxLength={200} required error={fe.title} />
        </div>
        <div className="sm:col-span-2">
          <TextField id="b-authors" label="Author(s)" name="authors" value={v.authors} onChange={set("authors")} maxLength={300} required hint="Separate several authors with commas." error={fe.authors} />
        </div>
        <SelectField id="b-cat" label="Category" name="categoryId" value={v.categoryId} onChange={set("categoryId")} options={options} required error={fe.categoryId} />
        <TextField id="b-isbn" label="ISBN (optional)" name="isbn" value={v.isbn} onChange={set("isbn")} maxLength={20} inputMode="numeric" hint="10 or 13 digits; hyphens are fine." error={fe.isbn} />
        <TextField id="b-pub" label="Publisher (optional)" name="publisher" value={v.publisher} onChange={set("publisher")} maxLength={120} error={fe.publisher} />
        <TextField id="b-ed" label="Edition (optional)" name="edition" value={v.edition} onChange={set("edition")} maxLength={40} error={fe.edition} />
        <TextField id="b-year" label="Year (optional)" name="publishedYear" value={v.publishedYear} onChange={set("publishedYear")} inputMode="numeric" maxLength={4} error={fe.publishedYear} />
        <TextField id="b-lang" label="Language (optional)" name="language" value={v.language} onChange={set("language")} maxLength={30} error={fe.language} />
        <TextField id="b-call" label="Call number (optional)" name="callNo" value={v.callNo} onChange={set("callNo")} maxLength={30} hint="The shelf mark, if the library uses one." error={fe.callNo} />
      </div>
      <FormStatus state={state} />
      <SubmitButton className="w-full sm:w-fit">{editing ? "Save book" : "Add book"}</SubmitButton>
    </form>
  );
}

// ─── Copies ──────────────────────────────────────────────────────────────────────────────────────────────────────
export function AddCopiesForm({ bookId, today }: { bookId: string; today: string }) {
  const [state, action] = useActionState(addCopiesAction, initialState);
  const [mode, setMode] = useState<"AUTO" | "MANUAL">("AUTO");
  const fe = state.fieldErrors ?? {};
  return (
    <form action={action} className="grid gap-4">
      <input type="hidden" name="bookId" value={bookId} />
      <fieldset className="grid gap-2">
        <legend className="text-sm font-medium">Accession numbers</legend>
        {(
          [
            ["AUTO", "Number them for me (next numbers in sequence)"],
            ["MANUAL", "I'll type the numbers already on the books"],
          ] as const
        ).map(([value, label]) => (
          <label key={value} className="flex min-h-11 items-center gap-3 text-sm">
            <input type="radio" name="accession" value={value} checked={mode === value} onChange={() => setMode(value)} className="size-5" />
            {label}
          </label>
        ))}
      </fieldset>
      <div className="grid gap-4 sm:grid-cols-2">
        {mode === "AUTO" ? (
          <TextField id="c-count" label="How many copies" name="count" type="number" inputMode="numeric" min={1} max={50} defaultValue="1" required error={fe.count} />
        ) : (
          <div className="grid gap-1.5 sm:col-span-2">
            <Label htmlFor="c-nos">Accession numbers</Label>
            <textarea id="c-nos" name="accessionNos" rows={3} maxLength={2000} required className={TEXTAREA} aria-invalid={fe.accessionNos ? true : undefined} aria-describedby="c-nos-hint" />
            <p id="c-nos-hint" className={fe.accessionNos ? "text-xs text-destructive" : "text-xs text-muted-foreground"}>
              {fe.accessionNos ?? "One per line or separated by commas — exactly as written on each book. At most 50."}
            </p>
          </div>
        )}
        <SelectField id="c-source" label="Acquired by" name="source" defaultValue="PURCHASE" options={SOURCES} error={fe.source} />
        <TextField id="c-date" label="Acquired on (optional)" name="acquiredOn" type="date" max={today} error={fe.acquiredOn} />
        <TextField id="c-price" label="Price per copy, ₹ (optional)" name="price" inputMode="decimal" maxLength={13} hint="Used as the replacement charge if a copy is lost." error={fe.price} />
      </div>
      <FormStatus state={state} />
      <SubmitButton className="w-full sm:w-fit">Add copies</SubmitButton>
    </form>
  );
}

export function CopyEditForm({ copy, today }: { copy: { id: string; version: number; acquiredOn: string; source: string; price: string }; today: string }) {
  const [state, action] = useActionState(updateCopyAction, initialState);
  const fe = state.fieldErrors ?? {};
  return (
    <form action={action} className="grid gap-3">
      <input type="hidden" name="id" value={copy.id} />
      <input type="hidden" name="version" value={String(copy.version)} />
      <div className="grid gap-3 sm:grid-cols-3">
        <SelectField id={`cs-${copy.id}`} label="Acquired by" name="source" defaultValue={copy.source} options={SOURCES} error={fe.source} />
        <TextField id={`cd-${copy.id}`} label="Acquired on" name="acquiredOn" type="date" max={today} defaultValue={copy.acquiredOn} error={fe.acquiredOn} />
        <TextField id={`cp-${copy.id}`} label="Price, ₹" name="price" inputMode="decimal" maxLength={13} defaultValue={copy.price} error={fe.price} />
      </div>
      <FormStatus state={state} />
      <SubmitButton variant="outline" className="w-full sm:w-fit">
        Save copy
      </SubmitButton>
    </form>
  );
}

/** Withdraw (reason required) or make available again. */
export function CopyStatusForm({ id, version, status }: { id: string; version: number; status: string }) {
  const [state, action] = useActionState(setCopyStatusAction, initialState);
  const withdrawing = status !== "WITHDRAWN";
  return (
    <form action={action} className="grid gap-3 sm:grid-cols-[1fr_auto] sm:items-end">
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="version" value={String(version)} />
      <input type="hidden" name="status" value={withdrawing ? "WITHDRAWN" : "AVAILABLE"} />
      {withdrawing ? (
        <TextField id={`cw-${id}`} label="Reason for withdrawing" name="reason" maxLength={200} required hint="For example: torn beyond repair, outdated edition." error={state.fieldErrors?.reason} />
      ) : (
        <input type="hidden" name="reason" value="" />
      )}
      <SubmitButton variant="outline" className="w-full sm:w-fit">
        {withdrawing ? "Withdraw copy" : "Make available again"}
      </SubmitButton>
      <div className="sm:col-span-2">
        <FormStatus state={state} />
      </div>
    </form>
  );
}

// ─── Legacy import ──────────────────────────────────────────────────────────────────────────────────────────────
const initialImport: CatalogueImportState = initialState;

/** Choose file → Check file (preview, nothing saved) → Import (the same file, re-checked and saved in one go). */
export function CatalogueImportForm() {
  const [state, action, pending] = useActionState(catalogueImportAction, initialImport);
  const plan = state.preview?.plan;
  // Dispatched by hand (not <form action>) so React does not reset the form: the chosen file stays selected between
  // "Check file" and "Import", and the server re-reads exactly that file.
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const fd = new FormData(e.currentTarget, (e.nativeEvent as SubmitEvent).submitter);
    startTransition(() => action(fd));
  };
  return (
    <form onSubmit={submit} className="grid gap-4">
      <div className="grid gap-1.5">
        <Label htmlFor="lib-file">Filled-in file (.xlsx or .csv)</Label>
        <input id="lib-file" name="file" type="file" required accept=".xlsx,.csv,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" className="min-h-11 rounded-lg border border-input p-2" />
        {state.fieldErrors?.file && <p className="text-xs text-destructive">{state.fieldErrors.file}</p>}
      </div>
      <div className="flex flex-col gap-2 sm:flex-row">
        <Button type="submit" name="intent" value="check" variant="outline" disabled={pending} className="min-h-11 w-full sm:w-fit">
          {pending ? "Please wait…" : "Check file"}
        </Button>
        {state.preview?.canConfirm && !state.imported && (
          <Button type="submit" name="intent" value="import" disabled={pending} className="min-h-11 w-full sm:w-fit">
            Import {plan!.counts.copies} cop{plan!.counts.copies === 1 ? "y" : "ies"}
          </Button>
        )}
      </div>
      <FormStatus state={state} />
      {state.imported && (
        <p role="status" className="text-sm">
          {state.imported.existingBooks > 0 && `${state.imported.existingBooks} existing book(s) got more copies. `}
          {state.imported.generated > 0 && state.imported.accessionFrom && `New accession numbers: ${state.imported.accessionFrom}${state.imported.accessionTo !== state.imported.accessionFrom ? ` to ${state.imported.accessionTo}` : ""}.`}
        </p>
      )}
      {plan && !state.imported && (
        <section aria-label="Check results" className="grid gap-2 rounded-lg border p-3 text-sm">
          {plan.fileProblem ? (
            <p className="text-destructive">{plan.fileProblem}</p>
          ) : (
            <>
              <p>
                {state.preview!.fileName}: {plan.counts.rows} row(s) → {plan.counts.newBooks} new book(s), {plan.counts.existingBooks} existing book(s), {plan.counts.copies} cop
                {plan.counts.copies === 1 ? "y" : "ies"} ({plan.counts.generated} to be numbered automatically). Nothing has been saved yet.
              </p>
              {plan.problems.length > 0 && (
                <>
                  <p className="font-medium text-destructive">Fix these rows and check the file again — nothing is imported while any row has a problem:</p>
                  <ul className="grid list-disc gap-1 pl-5">
                    {plan.problems.slice(0, 50).map((p) => (
                      <li key={p.row}>
                        Row {p.row}: {p.message}
                      </li>
                    ))}
                  </ul>
                  {plan.problems.length > 50 && <p>…and {plan.problems.length - 50} more.</p>}
                </>
              )}
            </>
          )}
        </section>
      )}
    </form>
  );
}
