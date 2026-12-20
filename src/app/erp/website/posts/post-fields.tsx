import { TextField } from "@/components/erp/form";
import { Check, MARKUP_HINT, TextArea } from "../fields";
import type { PostKind } from "../labels";

export interface PostDefaults {
  title?: string;
  summary?: string | null;
  body?: string;
  publishAt?: string;
  expiresAt?: string;
  eventStartsAt?: string;
  eventEndsAt?: string;
  eventLocation?: string | null;
  isPinned?: boolean;
}

/** Phase 8B-M3 — fields of a notice / news item / event. Times are school-local (the service converts them). */
export function PostFields({ kind, d = {} }: { kind: PostKind; d?: PostDefaults }) {
  return (
    <>
      <TextField label="Title" name="title" defaultValue={d.title ?? ""} maxLength={150} required />
      <TextArea label="Short summary (optional)" name="summary" defaultValue={d.summary ?? ""} rows={2} maxLength={300} hint="Shown in lists and search results." />
      <TextArea label="Text" name="body" defaultValue={d.body ?? ""} rows={10} maxLength={20000} hint={MARKUP_HINT} />
      {kind === "EVENT" && (
        <fieldset className="grid gap-3 rounded-lg border p-3 sm:grid-cols-2">
          <legend className="px-1 text-sm font-medium">Event</legend>
          <TextField label="Starts" name="eventStartsAt" type="datetime-local" defaultValue={d.eventStartsAt ?? ""} required />
          <TextField label="Ends (optional)" name="eventEndsAt" type="datetime-local" defaultValue={d.eventEndsAt ?? ""} />
          <div className="sm:col-span-2">
            <TextField label="Place (optional)" name="eventLocation" defaultValue={d.eventLocation ?? ""} maxLength={150} />
          </div>
        </fieldset>
      )}
      <fieldset className="grid gap-3 rounded-lg border p-3 sm:grid-cols-2">
        <legend className="px-1 text-sm font-medium">Display period (optional)</legend>
        <TextField label="Show from" name="publishAt" type="datetime-local" defaultValue={d.publishAt ?? ""} hint="Empty: from the moment it is published." />
        <TextField label="Show until" name="expiresAt" type="datetime-local" defaultValue={d.expiresAt ?? ""} hint="Empty: no end." />
      </fieldset>
      <Check label="Pin to the top of the list" name="isPinned" defaultChecked={d.isPinned} />
    </>
  );
}
