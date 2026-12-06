import Link from "next/link";
import { requireAuth } from "@/lib/auth/context";
import { searchCrewEmployees } from "@/modules/transport/crew.service";
import { canManageTransport } from "@/modules/transport/transport.policy";
import { NotPermitted } from "@/components/erp/not-permitted";
import { PageHeader } from "@/components/erp/page-header";
import { CrewForm } from "../../crew-form";

export const metadata = { title: "Add crew member" };

export default async function NewCrewPage() {
  const ctx = await requireAuth();
  if (!canManageTransport(ctx)) return <NotPermitted />;
  const employees = await searchCrewEmployees(ctx, "");
  return (
    <div className="mx-auto grid max-w-3xl gap-4">
      <p className="text-sm">
        <Link href="/erp/transport/crew" className="inline-flex min-h-11 items-center text-muted-foreground underline-offset-4 hover:underline">
          ← Transport crew
        </Link>
      </p>
      <PageHeader title="Add crew member" description="A driver, conductor or attendant: a staff member or an external person from an agency." />
      <CrewForm employees={employees} defaults={{ role: "DRIVER", kind: employees.length ? "EMPLOYEE" : "EXTERNAL", employeeId: "", externalName: "", externalPhone: "", agency: "", licenceNo: "", licenceExpiresOn: "" }} />
    </div>
  );
}
