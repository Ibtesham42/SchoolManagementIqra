import { requireAuth } from "@/lib/auth/context";
import { getCertificateSettings } from "@/modules/certificates/certificates.service";
import { canIssueCertificates, canPrepareCertificates } from "@/modules/certificates/certificates.policy";
import { hasPermission } from "@/lib/rbac/authorize";
import { NotPermitted } from "@/components/erp/not-permitted";
import { PageHeader } from "@/components/erp/page-header";
import { NumberingForm, StartNumberForm } from "../certificate-forms";
import { CertificateTabs } from "../certificate-tabs";

export const metadata = { title: "Certificate numbering" };

/** Phase 7C-M1 (O21) — one number series per type; no default; locked to the school administrator after the first issue. */
export default async function CertificateNumberingPage() {
  const ctx = await requireAuth();
  if (!canPrepareCertificates(ctx) && !(hasPermission(ctx, "settings.manage") && !ctx.portal)) return <NotPermitted />;
  const s = await getCertificateSettings(ctx);
  const canSave = canIssueCertificates(ctx) || s.canManageSettings;
  const anyUnissued = s.issued.BONAFIDE === 0 || s.issued.CHARACTER === 0 || s.issued.TRANSFER === 0;
  return (
    <div className="mx-auto grid max-w-3xl gap-4">
      <PageHeader title="Certificate numbering" description="Each type has its own series. Nothing can be issued until its format is set." />
      <CertificateTabs current="numbering" />
      {canSave ? (
        <NumberingForm defaults={{ ...s.formats, tcRequiresClearance: s.tcRequiresClearance }} canEdit={s.canEditFormat} canManageSettings={s.canManageSettings} />
      ) : (
        <ul className="grid gap-1 text-sm">
          <li>Bonafide: {s.formats.certBonafide ?? "not set"}</li>
          <li>Character: {s.formats.certCharacter ?? "not set"}</li>
          <li>Transfer: {s.formats.certTransfer ?? "not set"}</li>
        </ul>
      )}
      <p className="text-sm text-muted-foreground">
        Issued so far — bonafide {s.issued.BONAFIDE}, character {s.issued.CHARACTER}, transfer {s.issued.TRANSFER}. Cancelled certificates keep their numbers.
        {!s.shortCode && " The school's short code isn't set, so {CODE} can't be used yet."}
      </p>
      {s.canManageSettings && anyUnissued && (
        <section className="grid gap-2 rounded-xl border p-4" aria-label="Continue from the paper register">
          <h2 className="font-medium">Continue from the paper register</h2>
          <p className="text-sm text-muted-foreground">
            Before a type&apos;s first certificate, set the next number (for example 1201 if the last paper TC was 1200). The number can only move forward. If the format restarts each year or session, this applies to the current one.
          </p>
          <StartNumberForm />
        </section>
      )}
    </div>
  );
}
