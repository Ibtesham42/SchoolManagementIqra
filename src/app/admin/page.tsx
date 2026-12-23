import { redirect } from "next/navigation";
import { requireAuth } from "@/lib/auth/context";

/**
 * /admin — a short address for staff. No session → /admin/login; a parent or student → /portal; a pending password
 * change → its page (all in requireAuth). The dashboard itself stays at /erp, where every page checks its permission.
 */
export default async function AdminPage() {
  await requireAuth();
  redirect("/erp");
}
