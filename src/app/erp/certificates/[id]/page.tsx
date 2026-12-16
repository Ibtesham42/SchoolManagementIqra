import Link from "next/link";
import { notFound } from "next/navigation";
import { requireAuth } from "@/lib/auth/context";
import { NotFoundError } from "@/lib/errors";
import { formatDate } from "@/lib/format";
import { hasClearanceIssues } from "@/modules/certificates/certificate-rules";
import { canPrepareCertificates } from "@/modules/certificates/certificates.policy";
import { getCertificate } from "@/modules/certificates/certificates.service";
import { Badge } from "@/components/ui/badge";
import { NotPermitted } from "@/components/erp/not-permitted";
import { PageHeader } from "@/components/erp/page-header";
import { DraftForm, IssueForm, ReasonForm, RefActionButton } from "../certificate-forms";
import { CertificateTabs } from "../certificate-tabs";
import { STATUS_LABEL, TYPE_LABEL } from "../labels";

export const metadata = { title: "Certificate" };

/** Phase 7C-M2 / M3 — one certificate: edit the draft, issue (TC: clearance panel + acknowledgement), finish, download, cancel, duplicate. */
export default async function CertificatePage({ params }: { params: Promise<{ id: string }> }) {
  const ctx = await requireAuth();
  if (!canPrepareCertificates(ctx)) return <NotPermitted />;
  const { id } = await params;
  const c = await getCertificate(ctx, id.slice(0, 64)).catch((e) => {
    if (e instanceof NotFoundError) notFound();
    throw e;
  });
  const can = (a: string) => c.actions.includes(a as (typeof c.actions)[number]);
  const issues = c.clearance ? hasClearanceIssues(c.clearance) : false;
  return (
    <div className="mx-auto grid max-w-3xl gap-4">
      <PageHeader title={`${TYPE_LABEL[c.type]}${c.serialNo ? ` ${c.serialNo}` : " (draft)"}${c.copyKind === "DUPLICATE" ? " — duplicate" : ""}`} />
      <CertificateTabs current="register" />
      <section className="grid gap-1 rounded-xl border p-4 text-sm" aria-label="Certificate">
        <span className="flex flex-wrap items-center gap-2">
          <Badge variant={c.status === "CANCELLED" || c.status === "ISSUING" ? "destructive" : "secondary"}>{STATUS_LABEL[c.status]}</Badge>
          {c.documentRevoked && c.status === "ISSUED" && <Badge variant="outline">Replaced by a duplicate — no longer verifies</Badge>}
        </span>
        <span>
          {c.student.fullName} <span className="font-mono text-xs">{c.student.studentCode}</span> · admission no. {c.student.admissionNo} · {c.student.className} {c.student.sectionCode} ({c.student.sessionName}) · {c.student.studentStatus.toLowerCase()}
        </span>
        <span className="text-muted-foreground">
          Prepared {formatDate(c.preparedAt)}
          {c.preparedByMe ? " by you" : ""}
          {c.issuedAt ? ` · issued ${formatDate(c.issuedAt)}` : ""}
          {c.cancelledAt ? ` · cancelled ${formatDate(c.cancelledAt)}: ${c.cancelReason}` : ""}
          {c.printCount > 0 ? ` · downloaded ${c.printCount}×` : ""}
        </span>
        {c.duplicateOfId && (
          <Link href={`/erp/certificates/${c.duplicateOfId}`} className="underline">
            The copy this duplicate replaces
          </Link>
        )}
      </section>

      {can("download") && (
        <a href={`/api/v1/certificates/${c.id}/pdf`} className="inline-flex min-h-11 w-fit items-center rounded-lg border px-4 text-sm font-medium hover:bg-muted">
          Download PDF
        </a>
      )}

      {can("edit") && (
        <section className="grid gap-3" aria-label="Details">
          <h2 className="font-medium">Details</h2>
          <DraftForm id={c.id} version={c.version} type={c.type} values={c.fields} />
        </section>
      )}

      {c.clearance && (
        <section className="grid gap-2 rounded-xl border p-4" aria-label="Clearance">
          <h2 className="font-medium">Before issuing the TC</h2>
          <ul className="grid gap-1 text-sm">
            <li>Fees: {c.clearance.hasFeeDues ? (c.clearance.feesOutstanding ? `₹${c.clearance.feesOutstanding} outstanding` : "dues outstanding") : "nothing outstanding"}</li>
            <li>Library: {c.clearance.openLoans} book{c.clearance.openLoans === 1 ? "" : "s"} not returned, {c.clearance.libraryFinesDue} fine{c.clearance.libraryFinesDue === 1 ? "" : "s"} unpaid</li>
            <li>Transport: {c.clearance.liveTransport ? "still allocated" : "none"}</li>
          </ul>
          {issues && c.requiresClearance && <p className="text-sm text-destructive">The school requires clearance first: settle these items, then issue.</p>}
        </section>
      )}

      {can("issue") && !c.formatSet && (
        <p className="text-sm text-destructive">
          Set this type&apos;s number format first (<Link href="/erp/certificates/numbering" className="underline">Numbering</Link>).
        </p>
      )}
      {can("issue") && c.makerChecker && <p className="text-sm text-muted-foreground">{c.makerChecker}</p>}
      {can("issue") && c.formatSet && !c.makerChecker && <IssueForm id={c.id} version={c.version} needsAck={issues && !c.requiresClearance} blocked={issues && c.requiresClearance} />}
      {can("finish") && (
        <div className="grid gap-2">
          <p className="text-sm">The number {c.serialNo} is reserved, but the PDF wasn&apos;t stored. Finish to make it (the number doesn&apos;t change).</p>
          {c.makerChecker ? <p className="text-sm text-muted-foreground">{c.makerChecker}</p> : <RefActionButton id={c.id} version={c.version} kind="finish" />}
        </div>
      )}
      {can("discard") && <RefActionButton id={c.id} version={c.version} kind="discard" />}
      {can("duplicate") && !c.documentRevoked && <ReasonForm id={c.id} version={c.version} kind="duplicate" />}
      {can("cancel") && <ReasonForm id={c.id} version={c.version} kind="cancel" />}
    </div>
  );
}
