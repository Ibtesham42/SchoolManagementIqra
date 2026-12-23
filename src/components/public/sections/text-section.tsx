import { RichText } from "../rich-text";
import { SectionShell } from "./section-shell";

export function TextSection({ heading, body }: { heading?: string; body: string }) {
  return (
    <SectionShell heading={heading} label="Text">
      <RichText text={body} />
    </SectionShell>
  );
}
