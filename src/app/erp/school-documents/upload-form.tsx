"use client";

import { useState } from "react";
import { SelectField, TextField } from "@/components/erp/form";
import { Button } from "@/components/ui/button";
import { checkFileSize } from "@/lib/storage/upload-limits";
import { CATEGORY_OPTIONS } from "./labels";

/**
 * Plain multipart form to POST /api/v1/school-documents (never a server action — 10 MB, KI-048 pattern). With
 * `supersedesId` it uploads a new version of that document. Size pre-checked here; the route re-checks everything.
 */
export function SchoolDocumentUploadForm({ maxBytes, supersedes }: { maxBytes: number; supersedes?: { id: string; category: string; title: string; label: string | null; confidential: boolean } }) {
  const [error, setError] = useState<string | null>(null);
  const [category, setCategory] = useState(supersedes?.category ?? "AFFILIATION");
  const p = supersedes ? "sv" : "sd";
  return (
    <form
      method="post"
      action="/api/v1/school-documents"
      encType="multipart/form-data"
      className="grid gap-3"
      onSubmit={(e) => {
        const input = e.currentTarget.elements.namedItem("file") as HTMLInputElement | null;
        const message = checkFileSize(input?.files?.[0], maxBytes);
        setError(message);
        if (message) e.preventDefault();
      }}
    >
      <input type="hidden" name="supersedesId" value={supersedes?.id ?? ""} />
      <div className="grid gap-3 sm:grid-cols-2">
        <SelectField label="Category" id={`${p}-cat`} name="category" value={category} onChange={(e) => setCategory(e.target.value)} options={CATEGORY_OPTIONS} required />
        {category === "OTHER" ? <TextField label="Kind of document" id={`${p}-label`} name="label" maxLength={80} required defaultValue={supersedes?.label ?? ""} /> : <input type="hidden" name="label" value="" />}
        <TextField label="Title" id={`${p}-title`} name="title" maxLength={150} required defaultValue={supersedes?.title ?? ""} hint="For example: CBSE affiliation, Fire safety NOC." />
        <TextField label="Reference number (optional)" id={`${p}-ref`} name="referenceNo" maxLength={60} autoComplete="off" />
        <TextField label="Issuing authority (optional)" id={`${p}-auth`} name="authority" maxLength={120} />
        <TextField label="Issued on (optional)" id={`${p}-issued`} name="issuedOn" type="date" />
        <TextField label="Valid from (optional)" id={`${p}-from`} name="validFrom" type="date" />
        <TextField label="Expires on (leave empty if it doesn't)" id={`${p}-exp`} name="expiresOn" type="date" hint="A reminder goes out 30 days before." />
      </div>
      <label className="flex min-h-11 items-center gap-2 text-sm">
        <input type="checkbox" name="confidential" value="on" defaultChecked={supersedes?.confidential ?? false} className="size-5" />
        Confidential (only school administrators can see it)
      </label>
      <div className="grid gap-1.5">
        <label htmlFor={`${p}-file`} className="text-sm font-medium">
          File
        </label>
        <input
          id={`${p}-file`}
          name="file"
          type="file"
          required
          accept="application/pdf,image/jpeg,image/png"
          aria-describedby={`${p}-file-hint${error ? ` ${p}-file-error` : ""}`}
          className="min-h-11 w-full rounded-lg border border-input bg-background px-3 py-2 text-sm file:mr-3 file:rounded-md file:border-0 file:bg-muted file:px-3 file:py-1"
        />
        <p id={`${p}-file-hint`} className="text-xs text-muted-foreground">
          PDF, JPEG or PNG, up to {Math.round(maxBytes / 1024 / 1024)} MB.{supersedes ? " The current version moves to the history." : ""}
        </p>
        {error && (
          <p id={`${p}-file-error`} role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
      </div>
      <Button type="submit" className="min-h-11 w-full sm:w-fit">
        {supersedes ? "Upload new version" : "Upload document"}
      </Button>
    </form>
  );
}
