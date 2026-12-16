import { requireAuth } from "@/lib/auth/context";
import { canReadSchoolDocs } from "@/modules/schooldocs/schooldocs.policy";
import { listExpiringSchoolDocuments } from "@/modules/schooldocs/schooldocs.service";
import { NotPermitted } from "@/components/erp/not-permitted";
import { PageHeader } from "@/components/erp/page-header";
import { DocList } from "../doc-list";
import { SchoolDocTabs } from "../tabs";

export const metadata = { title: "Expiring school documents" };

/** Phase 7E-M2 — current documents expired or expiring within 60 days (the daily alert links here). */
export default async function ExpiringSchoolDocumentsPage() {
  const ctx = await requireAuth();
  if (!canReadSchoolDocs(ctx)) return <NotPermitted />;
  const r = await listExpiringSchoolDocuments(ctx, 60);
  return (
    <div className="mx-auto grid max-w-4xl gap-4">
      <PageHeader title="Expiring documents" description="Current documents already expired or expiring in the next 60 days, soonest first." />
      <SchoolDocTabs current="expiring" />
      <DocList rows={r.rows} />
    </div>
  );
}
