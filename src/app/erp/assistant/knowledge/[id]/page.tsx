import { notFound } from "next/navigation";
import { requireAuth } from "@/lib/auth/context";
import { NotFoundError } from "@/lib/errors";
import { hasPermission } from "@/lib/rbac/authorize";
import { getKnowledge } from "@/modules/assistant/assistant.service";
import { KNOWLEDGE_BODY_MAX } from "@/modules/assistant/assistant.schemas";
import { ActionForm } from "@/components/erp/action-form";
import { ConfirmAction } from "@/components/erp/confirm-action";
import { NotPermitted } from "@/components/erp/not-permitted";
import { PageHeader } from "@/components/erp/page-header";
import { TextField } from "@/components/erp/form";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { BackLink } from "../../../website/back-link";
import { TextArea } from "../../../website/fields";
import { InlineAction } from "../../../website/inline-action";
import { deleteKnowledgeAction, publishKnowledgeAction, setKnowledgeActiveAction, unpublishKnowledgeAction, updateKnowledgeAction } from "../../actions";

export const metadata = { title: "Assistant information" };

/** Phase 9-M1 — one knowledge item: edit, publish / unpublish, switch on / off, delete a draft (chatbot.manage). */
export default async function KnowledgePage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const ctx = await requireAuth();
  if (ctx.portal || !hasPermission(ctx, "chatbot.manage")) return <NotPermitted />;
  const [{ id }, sp] = await Promise.all([params, searchParams]);
  let k: Awaited<ReturnType<typeof getKnowledge>>;
  try {
    k = await getKnowledge(ctx, id);
  } catch (e) {
    if (e instanceof NotFoundError) notFound();
    throw e;
  }
  const ref = { id: k.id, version: String(k.version) };
  const published = k.status === "PUBLISHED";
  return (
    <div className="grid gap-4">
      <BackLink href="/erp/assistant">School assistant</BackLink>
      <PageHeader title={k.title} description={published ? `Published · ${k._count.chunks} search passage${k._count.chunks === 1 ? "" : "s"}${k.isActive ? "" : " · switched off"}` : "Draft — the assistant does not use it until it is published."} />
      {sp.saved === "1" && (
        <Alert>
          <AlertDescription role="status">Saved as a draft.</AlertDescription>
        </Alert>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant={published ? "default" : "secondary"}>{published ? "Published" : "Draft"}</Badge>
        {!k.isActive && <Badge variant="outline">Off</Badge>}
      </div>
      <Card>
        <CardContent>
          <ActionForm action={updateKnowledgeAction} submit={published ? "Save (updates the live answer)" : "Save draft"} keep>
            <input type="hidden" name="id" value={k.id} />
            <input type="hidden" name="version" value={String(k.version)} />
            <TextField label="Title" name="title" maxLength={200} required defaultValue={k.title} />
            <TextArea label="Text" name="body" rows={14} maxLength={KNOWLEDGE_BODY_MAX} required defaultValue={k.body} hint="Plain text. Blank line = new paragraph. Write only public information." />
          </ActionForm>
        </CardContent>
      </Card>
      <div className="flex flex-wrap gap-2">
        {published ? (
          <InlineAction action={unpublishKnowledgeAction} fields={ref}>
            Move back to draft
          </InlineAction>
        ) : (
          <InlineAction action={publishKnowledgeAction} fields={ref} variant="default">
            Publish
          </InlineAction>
        )}
        <InlineAction action={setKnowledgeActiveAction} fields={{ ...ref, isActive: k.isActive ? "false" : "true" }}>
          {k.isActive ? "Switch off" : "Switch on"}
        </InlineAction>
        {!published && <ConfirmAction label="Delete draft" title="Delete this draft?" description="This can't be undone." confirmLabel="Delete" action={deleteKnowledgeAction} fields={ref} variant="destructive" />}
      </div>
    </div>
  );
}
