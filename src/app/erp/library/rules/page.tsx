import { requireAuth } from "@/lib/auth/context";
import { getLibraryRules } from "@/modules/library/desk.service";
import { canReadLibrary } from "@/modules/library/library.policy";
import { canEditLibrarySettings } from "@/modules/settings/settings.service";
import { NotPermitted } from "@/components/erp/not-permitted";
import { PageHeader } from "@/components/erp/page-header";
import { LibrarySettingsForm } from "../desk-forms";
import { LibraryTabs } from "../library-tabs";

export const metadata = { title: "Library rules" };

/** Phase 7B-M3 (O11, O15) — loan rules per borrower group and late fines. Editable by library.manage / settings.manage. */
export default async function LibraryRulesPage() {
  const ctx = await requireAuth();
  if (!canReadLibrary(ctx)) return <NotPermitted />;
  const rules = await getLibraryRules(ctx);
  const canEdit = canEditLibrarySettings(ctx);
  return (
    <div className="mx-auto grid max-w-3xl gap-4">
      <PageHeader title="Library rules" description="How many books each group may borrow, for how long, and the late-return fine. Books can't be issued to a group until its rules are set." />
      <LibraryTabs current="rules" />
      {!rules.hasCurrentSession && <p className="text-sm text-destructive">No current academic session is set in Settings, so books can&apos;t be issued yet.</p>}
      <LibrarySettingsForm defaults={{ STUDENT: rules.loanRules.STUDENT, EMPLOYEE: rules.loanRules.EMPLOYEE, fines: rules.fines }} canEdit={canEdit} />
    </div>
  );
}
