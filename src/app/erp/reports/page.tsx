import Link from "next/link";
import { requireAuth } from "@/lib/auth/context";
import { hasPermission, scopeFor, type AuthContext } from "@/lib/rbac/authorize";
import type { PermissionKey } from "@/lib/rbac/catalog";
import { canPrepareCertificates } from "@/modules/certificates/certificates.policy";
import { canReadFeeReports } from "@/modules/fees/fees.policy";
import { canBrowseEmployees, canViewAttendanceSummary } from "@/modules/hr/hr.policy";
import { canReadInventory } from "@/modules/inventory/inventory.policy";
import { canReadLibrary } from "@/modules/library/library.policy";
import { canReadSchoolDocs } from "@/modules/schooldocs/schooldocs.policy";
import { canReadTransport } from "@/modules/transport/transport.policy";
import { Badge } from "@/components/ui/badge";
import { NotPermitted } from "@/components/erp/not-permitted";
import { PageHeader } from "@/components/erp/page-header";

export const metadata = { title: "Reports" };

const all = (ctx: AuthContext, k: PermissionKey) => !ctx.portal && hasPermission(ctx, k) && scopeFor(ctx, k) === "ALL";

interface ReportLink {
  href: string;
  title: string;
  description: string;
  group: "Students" | "Staff" | "Finance" | "Operations" | "Records";
  /** Whether this user may open it (the page and its service re-check). */
  show: (ctx: AuthContext) => boolean;
  /** Whether a CSV download exists AND this user may run it (export.run + the same read at ALL; the service re-checks). */
  csv: (ctx: AuthContext) => boolean;
}

const exporter = (ctx: AuthContext) => all(ctx, "export.run");

/**
 * Phase 7F-M4 — the reports index. Links only; every report keeps its own page, gate and export route (audited by
 * tests/unit/export-gate-audit.test.ts). Operational lists without CSV (low stock, maintenance, expiring documents) are
 * print-friendly pages that need only the domain read (PHASE_7_PLAN §2.6).
 */
const REPORTS: ReportLink[] = [
  { group: "Students", href: "/erp/students", title: "Student directory", description: "Filter by class, section and status; CSV of the filtered list.", show: (c) => all(c, "admission.read"), csv: (c) => exporter(c) && all(c, "admission.read") },
  { group: "Students", href: "/erp/certificates", title: "Certificate register", description: "Every bonafide, character and transfer certificate with its number and status.", show: canPrepareCertificates, csv: (c) => exporter(c) && canPrepareCertificates(c) },
  { group: "Staff", href: "/erp/hr/employees", title: "Staff directory", description: "Current and former staff; CSV of the filtered list.", show: canBrowseEmployees, csv: (c) => exporter(c) && canBrowseEmployees(c) },
  { group: "Staff", href: "/erp/staff-attendance/summary", title: "Attendance summary for payroll", description: "Month-wise present, leave and absent days per staff member.", show: canViewAttendanceSummary, csv: (c) => exporter(c) && canViewAttendanceSummary(c) },
  { group: "Finance", href: "/erp/fees/reports", title: "Fee reports", description: "Collections, dues, defaulters and concessions.", show: canReadFeeReports, csv: (c) => exporter(c) && canReadFeeReports(c) },
  { group: "Finance", href: "/erp/payroll", title: "Payroll registers", description: "Each prepared payroll run, with its salary register.", show: (c) => all(c, "payroll.read"), csv: (c) => exporter(c) && all(c, "payroll.read") },
  { group: "Operations", href: "/erp/transport/reports", title: "Transport reports", description: "Route rosters, vehicle documents and fee reconciliation.", show: canReadTransport, csv: (c) => exporter(c) && canReadTransport(c) },
  { group: "Operations", href: "/erp/library/reports", title: "Library reports", description: "Overdue books, issue and fines registers, accession and stock sheets.", show: canReadLibrary, csv: (c) => exporter(c) && canReadLibrary(c) },
  { group: "Operations", href: "/erp/inventory/low-stock", title: "Low stock", description: "Items at or below their reorder level.", show: canReadInventory, csv: () => false },
  { group: "Operations", href: "/erp/inventory/maintenance", title: "Asset maintenance due", description: "Services and inspections due in the next 30 days, and overdue.", show: canReadInventory, csv: () => false },
  { group: "Records", href: "/erp/school-documents/expiring", title: "Expiring school documents", description: "Affiliation, NOCs, insurance and other records expired or expiring soon.", show: canReadSchoolDocs, csv: () => false },
];
const GROUPS = ["Students", "Staff", "Finance", "Operations", "Records"] as const;

export default async function ReportsPage() {
  const ctx = await requireAuth();
  const visible = REPORTS.filter((r) => r.show(ctx));
  if (visible.length === 0) return <NotPermitted />;
  return (
    <div className="mx-auto grid max-w-4xl gap-6">
      <PageHeader title="Reports" description="Every report you can open, in one place. CSV downloads are limited to 5,000 rows and recorded in the audit log." />
      {GROUPS.map((g) => {
        const rows = visible.filter((r) => r.group === g);
        if (rows.length === 0) return null;
        return (
          <section key={g} aria-labelledby={`rep-${g}`} className="grid gap-2">
            <h2 id={`rep-${g}`} className="font-medium">
              {g}
            </h2>
            <ul className="grid gap-2 sm:grid-cols-2">
              {rows.map((r) => (
                <li key={r.href}>
                  <Link href={r.href} className="grid min-h-14 gap-1 rounded-xl border p-4 hover:bg-muted/50">
                    <span className="flex flex-wrap items-center gap-2 font-medium">
                      {r.title}
                      {r.csv(ctx) && <Badge variant="secondary">CSV</Badge>}
                    </span>
                    <span className="text-sm text-muted-foreground">{r.description}</span>
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        );
      })}
    </div>
  );
}
