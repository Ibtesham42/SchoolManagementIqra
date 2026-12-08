import { requireAuth } from "@/lib/auth/context";
import { transportExpiryContext, transportSettingsForEditor } from "@/modules/transport/transport-dashboard.service";
import { canEditTransportSettings } from "@/modules/settings/settings.service";
import { canManageTransport, canReadTransport } from "@/modules/transport/transport.policy";
import { Card, CardContent } from "@/components/ui/card";
import { NotPermitted } from "@/components/erp/not-permitted";
import { PageHeader } from "@/components/erp/page-header";
import { TransportSettingsForm } from "../settings-form";
import { TransportTabs } from "../transport-tabs";

export const metadata = { title: "Transport settings" };

/** Phase 7A (O7) — required vehicle documents and expiry alert days. transport.manage (ALL); the service re-checks. */
export default async function TransportSettingsPage() {
  const ctx = await requireAuth();
  // Readable for the settings owners even without transport.read (School Admin holds settings.manage).
  if (!canEditTransportSettings(ctx)) return <NotPermitted />;
  const exp = canReadTransport(ctx) ? await transportExpiryContext(ctx) : await transportSettingsForEditor(ctx);
  return (
    <div className="mx-auto grid max-w-3xl gap-4">
      <PageHeader title="Transport settings" description="Required vehicle documents and when to warn before documents and licences expire." />
      <TransportTabs current="settings" manage rollover={canManageTransport(ctx)} />
      <Card>
        <CardContent className="pt-6">
          <TransportSettingsForm mandatory={exp.mandatoryDocTypes} alertDays={exp.alertDays} />
        </CardContent>
      </Card>
    </div>
  );
}
