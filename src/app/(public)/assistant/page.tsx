import { MAX_QUESTION_CHARS } from "@/chatbot/answer";
import { loadAssistantSettings } from "@/chatbot/store";
import { PageHeading } from "@/components/public/page-heading";
import { AssistantForm } from "./assistant-form";
import { publicMetadata } from "../page-meta";

export const generateMetadata = () => publicMetadata({ path: "/assistant", title: "Ask the school" });

/**
 * Phase 9-M2 — public /assistant: answers questions about the school from its published FAQs and information only
 * (owner decision P9-O1/O2). Never reads ERP data (ADR-011). Settings are cached (no database read per visit).
 */
export default async function AssistantPage() {
  const settings = await loadAssistantSettings();
  return (
    <>
      <PageHeading title="Ask the school" />
      <div className="mx-auto grid w-full max-w-6xl grid-cols-1 gap-6 px-4 py-8 md:py-12">
      {settings.enabled ? (
        <>
          <p className="text-muted-foreground">{settings.greeting}</p>
          <AssistantForm maxLength={MAX_QUESTION_CHARS} />
          <p className="text-sm text-muted-foreground">Answers come from information the school has published. For anything about your own child or account, please sign in to the portal.</p>
        </>
      ) : (
        <p className="max-w-prose text-lg">The assistant is not available at the moment. Please contact the school office.</p>
      )}
      </div>
    </>
  );
}
