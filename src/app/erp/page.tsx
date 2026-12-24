import { CalendarCheck, ClipboardList, IndianRupee, KeyRound, Megaphone, ReceiptIndianRupee, UserPlus, Users } from "lucide-react";
import { requireAuth } from "@/lib/auth/context";
import { hasPermission, scopeFor } from "@/lib/rbac/authorize";
import { ROLES } from "@/lib/rbac/catalog";
import { myDuties } from "@/modules/events/events.service";
import { canReadReceipts } from "@/modules/fees/fees.policy";
import { noticeAccess } from "@/modules/notices/notices.service";
import { getDashboardSummary } from "@/modules/system/dashboard.service";
import { getUsageToday } from "@/modules/system/usage.service";
import { DashboardStats, QuickLinks, SetupChecklist, UsagePanel } from "@/components/erp/dashboard";
import { PageHeader } from "@/components/erp/page-header";
import { MyDuties } from "./events/my-duties";

export const metadata = { title: "Dashboard" };

export default async function DashboardPage() {
  const ctx = await requireAuth();
  const roleNames = ctx.roleKeys.map((k) => ROLES.find((r) => r.key === k)?.name ?? k);
  // Phase 7E-M3: own upcoming duties (staff accounts linked to an employee; empty otherwise).
  const [summary, duties, usage] = await Promise.all([getDashboardSummary(ctx), myDuties(ctx), hasPermission(ctx, "usage.read") ? getUsageToday(ctx) : null]);
  const can = (p: Parameters<typeof hasPermission>[1]) => hasPermission(ctx, p);
  const atAll = (p: Parameters<typeof hasPermission>[1]) => can(p) && scopeFor(ctx, p) === "ALL";
  const links = [
    { href: "/erp/admissions/new", label: "New admission", icon: ClipboardList, show: can("admission.create") },
    { href: "/erp/fees/collect", label: "Collect fees", icon: IndianRupee, show: atAll("fee.collect") },
    { href: "/erp/fees/receipts", label: "Fee receipts", icon: ReceiptIndianRupee, show: canReadReceipts(ctx) },
    { href: "/erp/academic/attendance", label: "Student attendance", icon: CalendarCheck, show: can("attendance.student.mark") },
    { href: "/erp/notices/new", label: "Write a notice", icon: Megaphone, show: noticeAccess(ctx).manage },
    { href: "/erp/users/new", label: "Add a user", icon: UserPlus, show: can("user.manage") },
    { href: "/erp/users", label: "Manage users", icon: Users, show: can("user.read") },
    { href: "/erp/account", label: "My account", icon: KeyRound, show: true },
  ].filter((q) => q.show).slice(0, 6);

  return (
    <div className="mx-auto grid max-w-6xl grid-cols-1 gap-6">
      <PageHeader title={`Welcome, ${ctx.displayName}`} description={`Signed in as ${roleNames.join(", ") || "no role assigned"}`} />
      {summary.setup && <SetupChecklist progress={summary.setup} />}
      <DashboardStats {...summary} />
      <MyDuties duties={duties} />
      <QuickLinks links={links} />
      {usage && <UsagePanel usage={usage} />}
    </div>
  );
}
