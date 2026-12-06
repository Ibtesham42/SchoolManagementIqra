import Link from "next/link";
import { requireAuth } from "@/lib/auth/context";
import { canManageTransport } from "@/modules/transport/transport.policy";
import { NotPermitted } from "@/components/erp/not-permitted";
import { PageHeader } from "@/components/erp/page-header";
import { VehicleForm } from "../../vehicle-form";

export const metadata = { title: "Add vehicle" };

export default async function NewVehiclePage() {
  const ctx = await requireAuth();
  if (!canManageTransport(ctx)) return <NotPermitted />;
  return (
    <div className="mx-auto grid max-w-3xl gap-4">
      <p className="text-sm">
        <Link href="/erp/transport/vehicles" className="inline-flex min-h-11 items-center text-muted-foreground underline-offset-4 hover:underline">
          ← Vehicles
        </Link>
      </p>
      <PageHeader title="Add vehicle" description="Add its documents (RC, insurance, fitness…) on the next page." />
      <VehicleForm defaults={{ registrationNo: "", label: "", kind: "BUS", seatingCapacity: "", ownership: "OWNED", contractorName: "" }} />
    </div>
  );
}
