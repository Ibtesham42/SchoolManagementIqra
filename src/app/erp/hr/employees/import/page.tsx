import { requireAuth } from "@/lib/auth/context";
import { STAFF_TEMPLATE_MESSAGES } from "@/lib/http/export-errors";
import { canImportEmployees } from "@/modules/hr/employee-import.service";
import { Button } from "@/components/ui/button";
import { NotPermitted } from "@/components/erp/not-permitted";
import { PageHeader } from "@/components/erp/page-header";
import { EmployeeImportForm } from "./import-form";

export const metadata = { title: "Import staff" };

/** Phase 7F-M2 (O31, O32) — bring in the staff the school already has at go-live, with their existing employee codes. */
export default async function EmployeeImportPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const ctx = await requireAuth();
  if (!canImportEmployees(ctx)) return <NotPermitted />;
  const code = (await searchParams).template;
  const templateError = typeof code === "string" && code in STAFF_TEMPLATE_MESSAGES ? STAFF_TEMPLATE_MESSAGES[code as keyof typeof STAFF_TEMPLATE_MESSAGES] : null;
  return (
    <div className="mx-auto grid max-w-3xl gap-4">
      <PageHeader title="Import staff" description="For staff who joined before the school started using the ERP. New staff are added with the staff form." />
      <ol className="grid list-decimal gap-1 pl-5 text-sm">
        <li>Add the departments and designations first. Write each one by its name or its code; the designation decides teaching or non-teaching.</li>
        <li>Write the employee code exactly as the school uses it today, or leave it blank to generate one.</li>
        <li>Dates are written 1985-07-20. PAN, bank, salary, address and emergency contact are not imported — add them on each staff record.</li>
        <li>Check the file, fix any rows it reports, then import. Up to 500 rows per file; nothing is saved unless every row is correct. Rows already imported are skipped.</li>
      </ol>
      <div className="flex flex-col gap-2 sm:flex-row">
        {(["xlsx", "csv"] as const).map((format) => (
          <form key={format} method="post" action="/api/v1/employees/import/template">
            <input type="hidden" name="format" value={format} />
            <Button type="submit" variant="outline" className="min-h-11 w-full sm:w-fit">
              Template ({format.toUpperCase()})
            </Button>
          </form>
        ))}
      </div>
      {templateError && (
        <p role="alert" className="text-sm text-destructive">
          {templateError}
        </p>
      )}
      <EmployeeImportForm />
    </div>
  );
}
