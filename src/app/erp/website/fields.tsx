import type { ReactNode } from "react";
import { Label } from "@/components/ui/label";

/** Phase 8B-M3 — plain, server-rendered form fields for the website screens (work without JavaScript; 44 px on touch). */
export const CHECK = "size-5 shrink-0 accent-primary";
export const CHECK_ROW = "flex min-h-11 items-center gap-3 rounded-lg border px-3 text-sm has-checked:border-primary pointer-fine:min-h-9";
export const FILE_INPUT = "min-h-11 rounded-lg border border-input p-2 text-sm";
export const LINK_BUTTON = "inline-flex min-h-11 items-center gap-1 rounded-lg border px-3 text-sm font-medium hover:bg-muted pointer-fine:min-h-9";

export function TextArea({ label, name, hint, defaultValue, rows = 6, maxLength, required, id }: { label: string; name: string; hint?: ReactNode; defaultValue?: string; rows?: number; maxLength?: number; required?: boolean; id?: string }) {
  const fieldId = id ?? name;
  return (
    <div className="grid gap-1.5">
      <Label htmlFor={fieldId}>{label}</Label>
      <textarea id={fieldId} name={name} defaultValue={defaultValue} rows={rows} maxLength={maxLength} required={required} aria-describedby={hint ? `${fieldId}-hint` : undefined} className="min-h-24 w-full rounded-lg border border-input bg-background px-3 py-2 text-base sm:text-sm" />
      {hint && (
        <p id={`${fieldId}-hint`} className="text-xs text-muted-foreground">
          {hint}
        </p>
      )}
    </div>
  );
}

export function Check({ label, name, defaultChecked, id }: { label: string; name: string; defaultChecked?: boolean; id?: string }) {
  return (
    <label className={CHECK_ROW} htmlFor={id ?? name}>
      <input type="checkbox" id={id ?? name} name={name} defaultChecked={defaultChecked} className={CHECK} />
      {label}
    </label>
  );
}

/** The restricted website markup (P8-O1): no HTML, only these marks. */
export const MARKUP_HINT = "Plain text. Blank line = new paragraph · ## Heading · - list item · **bold** · *italic* · [link text](https://…). HTML is not allowed.";
