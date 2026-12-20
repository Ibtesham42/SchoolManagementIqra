import { SelectField, TextField } from "@/components/erp/form";
import type { SectionType } from "@/modules/cms/sections";
import { CHECK, Check, MARKUP_HINT, TextArea } from "../fields";
import { HIGHLIGHT_ROWS } from "../section-form-data";

type Content = Record<string, unknown>;
const str = (c: Content, k: string) => (typeof c[k] === "string" ? (c[k] as string) : "");
const ctaOf = (c: Content) => (c.cta && typeof c.cta === "object" ? (c.cta as { label?: string; href?: string }) : {});
const LINK_HINT = "A page path such as /admissions, or an https:, mailto: or tel: link.";

/**
 * Phase 8B-M3 — the editor fields of one section type (names match section-form-data.ts). Server-rendered; the
 * service validates the content with the type's strict schema. Banner images are chosen from gallery photos.
 */
export function SectionFields({ type, content = {}, images }: { type: SectionType; content?: Content; images: { fileId: string; altText: string; albumTitle: string }[] }) {
  const heading = (required: boolean) => <TextField label={required ? "Heading" : "Heading (optional)"} name="heading" defaultValue={str(content, "heading")} maxLength={120} required={required} />;
  const button = (required: boolean) => (
    <fieldset className="grid gap-3 rounded-lg border p-3">
      <legend className="px-1 text-sm font-medium">{required ? "Button" : "Button (optional)"}</legend>
      <TextField label="Button text" name="ctaLabel" defaultValue={ctaOf(content).label ?? ""} maxLength={40} required={required} />
      <TextField label="Button link" name="ctaHref" defaultValue={ctaOf(content).href ?? ""} maxLength={500} hint={LINK_HINT} required={required} />
    </fieldset>
  );
  switch (type) {
    case "hero": {
      const chosen = str(content, "imageFileId");
      return (
        <>
          {heading(true)}
          <TextArea label="Text under the heading (optional)" name="subheading" defaultValue={str(content, "subheading")} rows={3} maxLength={300} />
          <fieldset className="grid gap-2 rounded-lg border p-3">
            <legend className="px-1 text-sm font-medium">Image (optional)</legend>
            {images.length === 0 ? (
              <p className="text-sm text-muted-foreground">Add photos to a gallery album first; banner images are chosen from the gallery.</p>
            ) : (
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                <label className="flex min-h-11 items-center gap-2 rounded-lg border p-2 text-sm has-checked:border-primary">
                  <input type="radio" name="imageFileId" value="" defaultChecked={!chosen} className={CHECK} /> No image
                </label>
                {images.map((img) => (
                  <label key={img.fileId} className="grid gap-1 rounded-lg border p-2 text-xs has-checked:border-primary has-checked:ring-2 has-checked:ring-primary/40">
                    {/* eslint-disable-next-line @next/next/no-img-element -- staff preview through the authorized file route */}
                    <img src={`/api/v1/files/${encodeURIComponent(img.fileId)}`} alt="" className="aspect-video w-full rounded object-cover" loading="lazy" />
                    <span className="flex items-center gap-2">
                      <input type="radio" name="imageFileId" value={img.fileId} defaultChecked={chosen === img.fileId} className={CHECK} aria-label={`${img.altText} (${img.albumTitle})`} />
                      <span className="line-clamp-2">{img.altText}</span>
                    </span>
                  </label>
                ))}
              </div>
            )}
            <TextField label="Image description for screen readers" name="imageAlt" defaultValue={str(content, "imageAlt")} maxLength={200} hint="Required when an image is chosen." />
          </fieldset>
          {button(false)}
        </>
      );
    }
    case "rich_text":
      return (
        <>
          {heading(false)}
          <TextArea label="Text" name="body" defaultValue={str(content, "body")} rows={12} maxLength={20000} required hint={MARKUP_HINT} />
        </>
      );
    case "highlights": {
      const items = Array.isArray(content.items) ? (content.items as { title?: string; text?: string }[]) : [];
      return (
        <>
          {heading(false)}
          <p className="text-sm text-muted-foreground">Up to {HIGHLIGHT_ROWS} cards. Leave a row empty to skip it; at least one is needed.</p>
          {Array.from({ length: HIGHLIGHT_ROWS }, (_, i) => (
            <fieldset key={i} className="grid gap-2 rounded-lg border p-3">
              <legend className="px-1 text-sm font-medium">Card {i + 1}</legend>
              <TextField label="Title" name={`item${i}Title`} defaultValue={items[i]?.title ?? ""} maxLength={80} />
              <TextArea label="Text" name={`item${i}Text`} defaultValue={items[i]?.text ?? ""} rows={2} maxLength={300} />
            </fieldset>
          ))}
        </>
      );
    }
    case "latest_posts":
      return (
        <>
          {heading(false)}
          <SelectField label="Show" name="kind" defaultValue={str(content, "kind") || "NOTICE"} options={[{ value: "NOTICE", label: "Notices" }, { value: "NEWS", label: "News" }, { value: "EVENT", label: "Upcoming events" }]} />
          <TextField label="How many (1–6)" name="count" type="number" min={1} max={6} defaultValue={String(content.count ?? 3)} required />
        </>
      );
    case "downloads":
      return (
        <>
          {heading(false)}
          <TextField label="Only this category (optional)" name="category" defaultValue={str(content, "category")} maxLength={60} hint="Leave empty to list every published download." />
        </>
      );
    case "gallery":
      return (
        <>
          {heading(false)}
          <TextField label="How many photos (1–12)" name="count" type="number" min={1} max={12} defaultValue={String(content.count ?? 6)} required />
        </>
      );
    case "call_to_action":
      return (
        <>
          {heading(true)}
          <TextArea label="Text (optional)" name="text" defaultValue={str(content, "text")} rows={3} maxLength={300} />
          {button(true)}
        </>
      );
    case "contact_details":
      return (
        <>
          {heading(false)}
          <p className="text-sm text-muted-foreground">Address, phone and email come from the school settings.</p>
          <Check label="Show the map (when the school has added one)" name="showMap" defaultChecked={content.showMap === true} />
        </>
      );
  }
}
