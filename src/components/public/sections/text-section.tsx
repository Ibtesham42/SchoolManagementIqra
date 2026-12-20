import { RichText } from "../rich-text";
import { SectionShell } from "./section-shell";

export function TextSection({ heading, body }: { heading?: string; body: string }) {
  return (
    <SectionShell heading={heading} label="Text">
      <div className="max-w-3xl">
        <RichText text={body} />
      </div>
    </SectionShell>
  );
}
