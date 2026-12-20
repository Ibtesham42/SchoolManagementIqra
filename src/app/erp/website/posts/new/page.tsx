import { requireAuth } from "@/lib/auth/context";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ActionForm } from "@/components/erp/action-form";
import { NotPermitted } from "@/components/erp/not-permitted";
import { createPostAction } from "../../actions";
import { websiteAccess } from "../../access";
import { BackLink } from "../../back-link";
import { isPostKind, KIND_LABEL, KIND_ONE } from "../../labels";
import { PostFields } from "../post-fields";

export const metadata = { title: "New website post" };

/** Phase 8B-M3 — a new DRAFT notice / news item / event. Its web address is fixed from the title when it is created. */
export default async function NewPostPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const ctx = await requireAuth();
  if (!websiteAccess(ctx).edit) return <NotPermitted />;
  const sp = await searchParams;
  const kind = isPostKind(sp.kind) ? sp.kind : "NOTICE";
  return (
    <div className="mx-auto grid max-w-3xl gap-4">
      <BackLink href={`/erp/website/posts?kind=${kind}`}>{KIND_LABEL[kind]}</BackLink>
      <Card>
        <CardHeader>
          <CardTitle>
            <h1 className="text-xl">New {KIND_ONE[kind]}</h1>
          </CardTitle>
          <CardDescription>Saved as a draft. Its web address is made from the title and does not change later.</CardDescription>
        </CardHeader>
        <CardContent>
          <ActionForm action={createPostAction} submit="Save draft" keep>
            <input type="hidden" name="kind" value={kind} />
            <PostFields kind={kind} />
          </ActionForm>
        </CardContent>
      </Card>
    </div>
  );
}
