import { requireAuth } from "@/lib/auth/context";
import { routeFormOptions, transportSessions } from "@/modules/transport/routes.service";
import { canManageTransport } from "@/modules/transport/transport.policy";
import { Card, CardContent } from "@/components/ui/card";
import { NotPermitted } from "@/components/erp/not-permitted";
import { PageHeader } from "@/components/erp/page-header";
import { RouteForm } from "../../m4-forms";
import { pickSession } from "../../transport-tabs";

export const metadata = { title: "Add route" };

/** Phase 7A-M4 — new route (transport.manage). Crew eligibility is re-checked when saved (KI-114). */
export default async function NewRoutePage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const ctx = await requireAuth();
  if (!canManageTransport(ctx)) return <NotPermitted />;
  const sessions = (await transportSessions(ctx)).filter((s) => s.status !== "CLOSED");
  const session = pickSession(sessions, (await searchParams).session);
  if (!session) return <NotPermitted />;
  const options = await routeFormOptions(ctx);
  return (
    <div className="mx-auto grid max-w-3xl gap-4">
      <PageHeader title="Add route" description={`For ${session.name}. Add stops after saving.`} />
      <Card>
        <CardContent className="pt-6">
          <RouteForm sessionId={session.id} options={options} />
        </CardContent>
      </Card>
    </div>
  );
}
