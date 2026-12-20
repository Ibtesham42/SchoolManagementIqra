import { requireAuth } from "@/lib/auth/context";
import { SOCIAL_LABELS, SOCIAL_NETWORKS } from "@/modules/settings/settings.schemas";
import { canEditWebsiteSettings, getWebsiteSettingsForEdit } from "@/modules/settings/settings.service";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ActionForm } from "@/components/erp/action-form";
import { TextField } from "@/components/erp/form";
import { NotPermitted } from "@/components/erp/not-permitted";
import { PageHeader } from "@/components/erp/page-header";
import { saveWebsiteSettingsAction } from "../actions";
import { websiteAccess } from "../access";
import { BackLink } from "../back-link";
import { TextArea } from "../fields";

export const metadata = { title: "Website settings" };

/**
 * Phase 8C-M1 (P8-O3) — the contact map and social links of the public site. The school's name, address, phones and
 * email come from School settings (not repeated here). Changes go live at once, so saving needs publishing rights.
 */
export default async function WebsiteSettingsPage() {
  const ctx = await requireAuth();
  const a = websiteAccess(ctx);
  if (!a.read) return <NotPermitted />;
  const s = await getWebsiteSettingsForEdit(ctx);
  const edit = canEditWebsiteSettings(ctx);
  const url = (n: (typeof SOCIAL_NETWORKS)[number]) => s.socialLinks.find((l) => l.network === n)?.url ?? "";

  const fields = (
    <>
      <TextArea
        label="Google Maps embed"
        name="mapEmbedUrl"
        rows={3}
        defaultValue={s.mapEmbedUrl ?? ""}
        hint="In Google Maps: Share → Embed a map → Copy HTML, then paste it here (or just the address starting with https://www.google.com/maps/embed?). Leave empty for no map."
      />
      <fieldset className="grid gap-3">
        <legend className="mb-1 text-sm font-medium">Social links (optional, full https:// addresses)</legend>
        {SOCIAL_NETWORKS.map((n) => (
          <TextField key={n} label={SOCIAL_LABELS[n]} name={`social_${n}`} type="url" inputMode="url" defaultValue={url(n)} maxLength={300} placeholder="https://" />
        ))}
      </fieldset>
    </>
  );

  return (
    <div className="mx-auto grid max-w-3xl gap-4">
      <BackLink href="/erp/website">Website</BackLink>
      <PageHeader title="Website settings" description="The map on the contact page and the social links in the footer. The school's name, address, phones and email come from School settings." />
      <Card>
        <CardHeader>
          <CardTitle>
            <h2 className="text-lg">Map and social links</h2>
          </CardTitle>
          <CardDescription>{edit ? "Changes appear on the website at once." : "Only staff with publishing rights can change these."}</CardDescription>
        </CardHeader>
        <CardContent>
          {edit ? (
            <ActionForm action={saveWebsiteSettingsAction} submit="Save" keep>
              {fields}
            </ActionForm>
          ) : (
            <dl className="grid gap-2 text-sm">
              <div>
                <dt className="font-medium">Map</dt>
                <dd className="text-muted-foreground">{s.mapEmbedUrl ? "Shown on the contact page." : "Not set."}</dd>
              </div>
              {s.socialLinks.map((l) => (
                <div key={l.network}>
                  <dt className="font-medium">{SOCIAL_LABELS[l.network]}</dt>
                  <dd className="break-all text-muted-foreground">{l.url}</dd>
                </div>
              ))}
            </dl>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
