import Link from "next/link";
import { notFound } from "next/navigation";
import { requireAuth } from "@/lib/auth/context";
import { NotFoundError } from "@/lib/errors";
import { canManageTransport } from "@/modules/transport/transport.policy";
import { PATH_ID } from "@/modules/transport/transport.schemas";
import { getVehicle } from "@/modules/transport/vehicles.service";
import { NotPermitted } from "@/components/erp/not-permitted";
import { PageHeader } from "@/components/erp/page-header";
import { VehicleForm } from "../../../vehicle-form";

export const metadata = { title: "Edit vehicle" };

export default async function EditVehiclePage({ params }: { params: Promise<{ id: string }> }) {
  const ctx = await requireAuth();
  if (!canManageTransport(ctx)) return <NotPermitted />;
  const { id } = await params;
  if (!PATH_ID.test(id)) notFound();
  const v = await getVehicle(ctx, id).catch((e: unknown) => {
    if (e instanceof NotFoundError) notFound();
    throw e;
  });
  return (
    <div className="mx-auto grid max-w-3xl gap-4">
      <p className="text-sm">
        <Link href={`/erp/transport/vehicles/${encodeURIComponent(v.id)}`} className="inline-flex min-h-11 items-center text-muted-foreground underline-offset-4 hover:underline">
          ← {v.label}
        </Link>
      </p>
      <PageHeader title={`Edit ${v.label}`} description="Fewer seats are refused while routes using this vehicle need more." />
      <VehicleForm
        defaults={{ id: v.id, version: v.version, registrationNo: v.registrationNo, label: v.label, kind: v.kind, seatingCapacity: String(v.seatingCapacity), ownership: v.ownership, contractorName: v.contractorName ?? "" }}
      />
    </div>
  );
}
