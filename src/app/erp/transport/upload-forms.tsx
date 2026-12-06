"use client";

import { useState } from "react";
import { SelectField, TextField } from "@/components/erp/form";
import { Button } from "@/components/ui/button";
import { checkFileSize } from "@/lib/storage/upload-limits";
import { DOC_TYPE_LABEL } from "./labels";

/**
 * Plain multipart forms to the dedicated upload routes (never server actions — 10 MB, KI-048 pattern). The size is
 * pre-checked in the browser; the route and service re-check everything.
 */
function FileInput({ id, maxBytes, error, hint }: { id: string; maxBytes: number; error: string | null; hint: string }) {
  return (
    <div className="grid gap-1.5">
      <label htmlFor={id} className="text-sm font-medium">
        File
      </label>
      <input
        id={id}
        name="file"
        type="file"
        required
        accept="application/pdf,image/jpeg,image/png"
        aria-describedby={`${id}-hint${error ? ` ${id}-error` : ""}`}
        className="min-h-11 w-full rounded-lg border border-input bg-background px-3 py-2 text-sm file:mr-3 file:rounded-md file:border-0 file:bg-muted file:px-3 file:py-1"
      />
      <p id={`${id}-hint`} className="text-xs text-muted-foreground">
        PDF, JPEG or PNG, up to {Math.round(maxBytes / 1024 / 1024)} MB. {hint}
      </p>
      {error && (
        <p id={`${id}-error`} role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}

const sizeGuard = (maxBytes: number, setError: (m: string | null) => void) => (e: React.FormEvent<HTMLFormElement>) => {
  const input = e.currentTarget.elements.namedItem("file") as HTMLInputElement | null;
  const message = checkFileSize(input?.files?.[0], maxBytes);
  setError(message);
  if (message) e.preventDefault();
};

export function VehicleDocumentUploadForm({ vehicleId, maxBytes }: { vehicleId: string; maxBytes: number }) {
  const [error, setError] = useState<string | null>(null);
  const [type, setType] = useState<keyof typeof DOC_TYPE_LABEL>("INSURANCE");
  return (
    <form method="post" action={`/api/v1/transport/vehicles/${vehicleId}/documents`} encType="multipart/form-data" className="grid gap-3 rounded-lg border p-3" onSubmit={sizeGuard(maxBytes, setError)}>
      <div className="grid gap-3 sm:grid-cols-2">
        <SelectField label="Document" id="vd-type" name="type" value={type} onChange={(e) => setType(e.target.value as keyof typeof DOC_TYPE_LABEL)} options={Object.entries(DOC_TYPE_LABEL).map(([value, label]) => ({ value, label }))} required />
        {type === "OTHER" ? <TextField label="Name of the document" id="vd-label" name="label" maxLength={60} required /> : <input type="hidden" name="label" value="" />}
        <TextField label="Number (optional)" id="vd-number" name="number" maxLength={40} autoComplete="off" hint="e.g. the policy or permit number." />
        <TextField label="Issued on" id="vd-issued" name="issuedOn" type="date" required />
        <TextField label="Valid until (leave empty if it doesn't expire)" id="vd-expires" name="expiresOn" type="date" />
      </div>
      <FileInput id="vd-file" maxBytes={maxBytes} error={error} hint="A new upload replaces the current document of the same type; the old one stays in the history." />
      <Button type="submit" className="w-full sm:w-fit">
        Upload document
      </Button>
    </form>
  );
}

export function LicenceScanUploadForm({ crewId, maxBytes, replacing }: { crewId: string; maxBytes: number; replacing: boolean }) {
  const [error, setError] = useState<string | null>(null);
  return (
    <form method="post" action={`/api/v1/transport/crew/${crewId}/licence`} encType="multipart/form-data" className="grid gap-3 rounded-lg border p-3" onSubmit={sizeGuard(maxBytes, setError)}>
      <FileInput id="cl-file" maxBytes={maxBytes} error={error} hint={replacing ? "Replaces the current scan." : "Only transport managers can open it."} />
      <Button type="submit" className="w-full sm:w-fit">
        {replacing ? "Replace scan" : "Upload scan"}
      </Button>
    </form>
  );
}
