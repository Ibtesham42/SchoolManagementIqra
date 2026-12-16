import { requireAuth } from "@/lib/auth/context";
import { STUDENT_TEMPLATE_MESSAGES } from "@/lib/http/export-errors";
import { getSchoolTimezone } from "@/modules/settings/settings.public";
import { canImportStudents, canManageImportWindow, currentImportWindow, studentImportSessions } from "@/modules/students/student-import.service";
import { ActionForm } from "@/components/erp/action-form";
import { Button } from "@/components/ui/button";
import { NotPermitted } from "@/components/erp/not-permitted";
import { PageHeader } from "@/components/erp/page-header";
import { closeImportWindowAction, openImportWindowAction } from "./actions";
import { StudentImportForm } from "./import-form";

export const metadata = { title: "Import students" };

/** Phase 7F-M1 (O31, O32) — bring in the students the school already has at go-live, with their admission numbers. */
export default async function StudentImportPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const ctx = await requireAuth();
  if (!canImportStudents(ctx)) return <NotPermitted />;
  const [sessions, window, timeZone] = await Promise.all([studentImportSessions(ctx), currentImportWindow(ctx), getSchoolTimezone()]);
  const time = (d: Date) => new Intl.DateTimeFormat("en-IN", { timeStyle: "short", dateStyle: "medium", timeZone }).format(d);
  const superAdmin = canManageImportWindow(ctx);
  const code = (await searchParams).template;
  const templateError = typeof code === "string" && code in STUDENT_TEMPLATE_MESSAGES ? STUDENT_TEMPLATE_MESSAGES[code as keyof typeof STUDENT_TEMPLATE_MESSAGES] : null;
  return (
    <div className="mx-auto grid max-w-3xl gap-4">
      <PageHeader title="Import students" description="For students admitted before the school started using the ERP. New admissions go through the admission form." />
      <ol className="grid list-decimal gap-1 pl-5 text-sm">
        <li>Create the classes and sections of the session first. The import never creates a section, and respects each section&apos;s capacity.</li>
        <li>Download the template and fill in one row per student. Write the admission number exactly as in the school register; the student ID is generated.</li>
        <li>Class is the class code (like C05); Section is the section name (like A). Dates are written 2015-04-12.</li>
        <li>Brothers and sisters share a guardian when the name and phone are written the same way. Aadhaar and medical details are not imported — add them on each student&apos;s record.</li>
        <li>Check the file, fix any rows it reports, then import. Up to 500 rows per file; nothing is saved unless every row is correct. Rows already imported are skipped.</li>
      </ol>
      <section aria-labelledby="window-h" className="grid gap-2 rounded-xl border p-4 text-sm">
        <h2 id="window-h" className="font-medium">
          Import window
        </h2>
        {window ? (
          <p role="status">
            Open until {time(window.expiresAt)}, opened by {window.openedByYou ? "you" : window.openedByName} — &ldquo;{window.reason}&rdquo;.{" "}
            {window.openedByYou ? "Another person with import rights must run the import." : "You can import now."}
          </p>
        ) : (
          <p role="status">
            Closed. Students imported from a file skip the two-person admission approval, so a Super Admin must open a 30-minute window with a reason, and a different person runs the
            import. You can still check a file while it is closed.
          </p>
        )}
        {superAdmin &&
          (window ? (
            <ActionForm action={closeImportWindowAction} submit="Close the window now" variant="outline">
              <input type="hidden" name="id" value={window.id} />
            </ActionForm>
          ) : (
            <ActionForm action={openImportWindowAction} submit="Open for 30 minutes">
              <label htmlFor="window-reason" className="grid gap-1.5">
                <span>Reason (recorded in the audit log and shown to the importer)</span>
                <span className="text-xs text-muted-foreground">Say why the import is needed. Don&apos;t include student names, phone numbers or ID numbers.</span>
                <textarea id="window-reason" name="reason" required minLength={10} maxLength={500} rows={2} className="min-h-11 rounded-lg border border-input p-2" />
              </label>
            </ActionForm>
          ))}
      </section>
      <div className="flex flex-col gap-2 sm:flex-row">
        {(["xlsx", "csv"] as const).map((format) => (
          <form key={format} method="post" action="/api/v1/students/import/template">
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
      {sessions.length === 0 ? <p className="text-sm">There is no open academic session. Add one under Academics first.</p> : <StudentImportForm sessions={sessions} />}
    </div>
  );
}
