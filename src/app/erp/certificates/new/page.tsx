import Link from "next/link";
import { requireAuth } from "@/lib/auth/context";
import { CERTIFICATE_TYPES, type CertificateTypeName } from "@/modules/certificates/certificate-rules";
import { canPrepareCertificates } from "@/modules/certificates/certificates.policy";
import { searchStudentsForCertificate } from "@/modules/certificates/certificates.service";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NotPermitted } from "@/components/erp/not-permitted";
import { PageHeader } from "@/components/erp/page-header";
import { PrepareForm } from "../certificate-forms";
import { CertificateTabs } from "../certificate-tabs";
import { TYPE_LABEL } from "../labels";

export const metadata = { title: "Prepare a certificate" };

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
const SELECT = "h-11 w-full rounded-lg border border-input bg-background px-3 text-base sm:text-sm";

/** Phase 7C-M2 — choose the type, find the student, enter the details; saved as a draft for the issuer. */
export default async function NewCertificatePage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const ctx = await requireAuth();
  if (!canPrepareCertificates(ctx)) return <NotPermitted />;
  const sp = await searchParams;
  const typeRaw = one(sp.type) ?? "BONAFIDE";
  const type: CertificateTypeName = (CERTIFICATE_TYPES as readonly string[]).includes(typeRaw) ? (typeRaw as CertificateTypeName) : "BONAFIDE";
  const q = (one(sp.q) ?? "").trim().slice(0, 100);
  const studentId = (one(sp.studentId) ?? "").slice(0, 64);
  const matches = q.length >= 2 ? await searchStudentsForCertificate(ctx, q) : [];
  const chosen = studentId ? matches.find((m) => m.studentId === studentId) ?? null : null;
  return (
    <div className="mx-auto grid max-w-3xl gap-4">
      <PageHeader title="Prepare a certificate" description="Drafts get their permanent number only when the principal (or vice principal) issues them." />
      <CertificateTabs current="new" />
      <form method="get" className="grid gap-3 sm:grid-cols-[12rem_1fr_auto] sm:items-end">
        <div className="grid gap-1.5">
          <Label htmlFor="ntype">Certificate</Label>
          <select id="ntype" name="type" defaultValue={type} className={SELECT}>
            {CERTIFICATE_TYPES.map((t) => (
              <option key={t} value={t}>
                {TYPE_LABEL[t]}
              </option>
            ))}
          </select>
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="nq">Student — ID, admission number or name</Label>
          <Input id="nq" name="q" defaultValue={q} minLength={2} maxLength={100} required className="h-11" />
        </div>
        <Button type="submit" variant="outline" className="min-h-11">
          Find
        </Button>
      </form>
      {type === "TRANSFER" && (
        <p className="text-sm text-muted-foreground">
          A TC needs the student&apos;s leaving recorded first (Students → the student → transfer / withdraw / graduate).
        </p>
      )}
      {q.length >= 2 && !chosen && (
        matches.length === 0 ? (
          <p className="text-sm text-muted-foreground">No student matches.</p>
        ) : (
          <ul className="grid gap-2">
            {matches.map((m) => (
              <li key={m.studentId}>
                <Link
                  href={`?${new URLSearchParams({ type, q, studentId: m.studentId })}`}
                  className="flex min-h-11 flex-wrap items-center gap-x-2 rounded-lg border px-3 py-2 text-sm hover:bg-muted"
                >
                  <span className="font-medium">{m.fullName}</span>
                  <span className="font-mono text-xs">{m.studentCode}</span>
                  <span className="text-muted-foreground">
                    {m.className} {m.sectionCode}
                    {m.enrollmentStatus !== "ACTIVE" ? ` · ${m.enrollmentStatus.toLowerCase()}` : ""}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )
      )}
      {chosen && (
        <section className="grid gap-3 rounded-xl border p-4" aria-label="Certificate details">
          <p className="text-sm">
            <span className="font-medium">{TYPE_LABEL[type]}</span> for <span className="font-medium">{chosen.fullName}</span> <span className="font-mono text-xs">{chosen.studentCode}</span> · {chosen.className} {chosen.sectionCode}{" "}
            <Link href={`?${new URLSearchParams({ type, q })}`} className="underline">
              change
            </Link>
          </p>
          <PrepareForm studentId={chosen.studentId} type={type} />
        </section>
      )}
    </div>
  );
}
