import Link from "next/link";
import { BookOpen } from "lucide-react";
import { requireAuth } from "@/lib/auth/context";
import { ASSISTANT_INSTRUCTIONS_MAX, ASSISTANT_TEXT_MAX } from "@/lib/ai/assistant-settings";
import { configuredProvider } from "@/lib/ai/provider";
import { hasPermission } from "@/lib/rbac/authorize";
import { listFaqs, listKnowledge } from "@/modules/assistant/assistant.service";
import { getAssistantSettingsForEdit } from "@/modules/settings/settings.service";
import { ActionForm } from "@/components/erp/action-form";
import { ConfirmAction } from "@/components/erp/confirm-action";
import { NotPermitted } from "@/components/erp/not-permitted";
import { PageHeader } from "@/components/erp/page-header";
import { TextField } from "@/components/erp/form";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Check, TextArea } from "../website/fields";
import { InlineAction } from "../website/inline-action";
import { createFaqAction, createKnowledgeAction, deleteFaqAction, setFaqActiveAction, updateAssistantSettingsAction, updateFaqAction } from "./actions";

export const metadata = { title: "School assistant" };

/**
 * Phase 9-M1 — the public assistant's settings, knowledge and FAQs (chatbot.manage; Super Admin by default). Everything
 * here is PUBLIC information the school writes itself: no student, parent, staff or financial data (owner decision
 * P9-O1/O2). The services enforce the permission; this page only hides what can't be used.
 */
export default async function AssistantAdminPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const ctx = await requireAuth();
  if (ctx.portal || !hasPermission(ctx, "chatbot.manage")) return <NotPermitted />;
  const sp = await searchParams;
  const page = Math.max(1, Number(typeof sp.page === "string" ? sp.page : "1") || 1);
  const [settings, knowledge, faqs] = await Promise.all([getAssistantSettingsForEdit(ctx), listKnowledge(ctx, { page }), listFaqs(ctx)]);
  const pages = Math.max(1, Math.ceil(knowledge.total / knowledge.pageSize));
  return (
    <div className="grid gap-4">
      <PageHeader title="School assistant" description="Answers visitors' questions on the public website from the FAQs and information below. It never sees student, staff or fee records." />
      {sp.deleted === "1" && (
        <Alert>
          <AlertDescription role="status">Draft deleted.</AlertDescription>
        </Alert>
      )}

      <Card>
        <CardHeader>
          <CardTitle>
            <h2>Settings</h2>
          </CardTitle>
          <CardDescription>
            The public page is <Link href="/assistant" className="underline">/assistant</Link>. AI answers are {configuredProvider() !== "none" ? "configured on the server (daily limit applies)" : "off: answers come only from your FAQs and published information"}.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <ActionForm action={updateAssistantSettingsAction} submit="Save settings" keep>
            <Check label="Assistant is on (visitors can ask questions)" name="enabled" defaultChecked={settings.enabled} />
            <TextField label="Greeting" name="greeting" maxLength={ASSISTANT_TEXT_MAX} defaultValue={settings.greeting} />
            <TextArea label="When no answer is found" name="fallbackText" rows={2} maxLength={ASSISTANT_TEXT_MAX} required defaultValue={settings.fallbackText} hint="For example, how to reach the school office." />
            <TextArea label="For personal questions" name="personalText" rows={2} maxLength={ASSISTANT_TEXT_MAX} required defaultValue={settings.personalText} hint="Shown when someone asks about a particular student, staff member or account." />
            <TextArea label="Extra instructions for AI answers (optional)" name="instructions" rows={3} maxLength={ASSISTANT_INSTRUCTIONS_MAX} defaultValue={settings.instructions} hint="Used only if AI answers are configured. The built-in safety rules always come first." />
          </ActionForm>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>
            <h2>Information</h2>
          </CardTitle>
          <CardDescription>Published items are searched to answer questions. Drafts and switched-off items are never used.</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4">
          {knowledge.rows.length === 0 ? (
            <p className="text-sm text-muted-foreground">No information yet.</p>
          ) : (
            <ul className="divide-y">
              {knowledge.rows.map((k) => (
                <li key={k.id} className="flex flex-wrap items-center justify-between gap-2 py-3">
                  <Link href={`/erp/assistant/knowledge/${encodeURIComponent(k.id)}`} className="inline-flex min-h-11 items-center gap-2 font-medium underline pointer-fine:min-h-9">
                    <BookOpen className="size-4" aria-hidden="true" /> {k.title}
                  </Link>
                  <span className="flex gap-2">
                    <Badge variant={k.status === "PUBLISHED" ? "default" : "secondary"}>{k.status === "PUBLISHED" ? "Published" : "Draft"}</Badge>
                    {!k.isActive && <Badge variant="outline">Off</Badge>}
                  </span>
                </li>
              ))}
            </ul>
          )}
          {pages > 1 && (
            <nav aria-label="Information pages" className="flex gap-2 text-sm">
              {page > 1 && <Link className="underline" href={`/erp/assistant?page=${page - 1}`}>Previous</Link>}
              <span>
                Page {page} of {pages}
              </span>
              {page < pages && <Link className="underline" href={`/erp/assistant?page=${page + 1}`}>Next</Link>}
            </nav>
          )}
          <details className="rounded-lg border p-3">
            <summary className="min-h-11 cursor-pointer content-center font-medium">Add information</summary>
            <div className="mt-3">
              <ActionForm action={createKnowledgeAction} submit="Save as draft">
                <TextField label="Title" name="title" maxLength={200} required hint="For example: Admission process, School timings, Transport." />
                <TextArea label="Text" name="body" rows={10} required hint="Plain text. Blank line = new paragraph. Write only public information." />
              </ActionForm>
            </div>
          </details>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>
            <h2>Frequently asked questions</h2>
          </CardTitle>
          <CardDescription>A close match is answered with the FAQ exactly as written here.</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-3">
          {faqs.length === 0 && <p className="text-sm text-muted-foreground">No FAQs yet.</p>}
          {faqs.map((f) => (
            <details key={f.id} className="rounded-lg border p-3">
              <summary className="flex min-h-11 cursor-pointer flex-wrap items-center justify-between gap-2 font-medium">
                <span>{f.question}</span>
                {!f.isActive && <Badge variant="outline">Off</Badge>}
              </summary>
              <div className="mt-3 grid gap-3">
                <ActionForm action={updateFaqAction} submit="Save FAQ" keep>
                  <input type="hidden" name="id" value={f.id} />
                  <input type="hidden" name="version" value={String(f.version)} />
                  <TextField label="Question" name="question" maxLength={300} required defaultValue={f.question} />
                  <TextArea label="Answer" name="answer" rows={4} maxLength={4000} required defaultValue={f.answer} />
                  <TextField label="Other words people may use (optional)" name="keywords" maxLength={1000} defaultValue={f.keywords.join(", ")} hint="Comma separated, for example: bus, van, pickup." />
                  <TextField label="Order" name="sortOrder" type="number" min={0} max={10000} defaultValue={String(f.sortOrder)} />
                </ActionForm>
                <div className="flex flex-wrap gap-2">
                  <InlineAction action={setFaqActiveAction} fields={{ id: f.id, version: String(f.version), isActive: f.isActive ? "false" : "true" }}>
                    {f.isActive ? "Switch off" : "Switch on"}
                  </InlineAction>
                  <ConfirmAction label="Delete" title="Delete this FAQ?" description="The assistant stops using it at once. This can't be undone." confirmLabel="Delete FAQ" action={deleteFaqAction} fields={{ id: f.id, version: String(f.version) }} variant="destructive" />
                </div>
              </div>
            </details>
          ))}
          <details className="rounded-lg border p-3">
            <summary className="min-h-11 cursor-pointer content-center font-medium">Add an FAQ</summary>
            <div className="mt-3">
              <ActionForm action={createFaqAction} submit="Add FAQ">
                <TextField label="Question" name="question" maxLength={300} required />
                <TextArea label="Answer" name="answer" rows={4} maxLength={4000} required />
                <TextField label="Other words people may use (optional)" name="keywords" maxLength={1000} hint="Comma separated." />
                <TextField label="Order" name="sortOrder" type="number" min={0} max={10000} defaultValue="0" />
              </ActionForm>
            </div>
          </details>
        </CardContent>
      </Card>
    </div>
  );
}
