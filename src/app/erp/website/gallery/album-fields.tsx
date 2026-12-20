import { TextField } from "@/components/erp/form";
import { TextArea } from "../fields";

export function AlbumFields({ d = {} }: { d?: { title?: string; description?: string | null; occasionOn?: string; publishAt?: string } }) {
  return (
    <>
      <TextField label="Title" name="title" defaultValue={d.title ?? ""} maxLength={150} required />
      <TextArea label="Description (optional)" name="description" defaultValue={d.description ?? ""} rows={2} maxLength={300} />
      <div className="grid gap-3 sm:grid-cols-2">
        <TextField label="Date of the occasion (optional)" name="occasionOn" type="date" defaultValue={d.occasionOn ?? ""} />
        <TextField label="Show from (optional)" name="publishAt" type="datetime-local" defaultValue={d.publishAt ?? ""} hint="Empty: from the moment it is published." />
      </div>
    </>
  );
}
