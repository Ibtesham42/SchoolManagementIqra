import { isAuthorizedCron, runCleanup } from "@/lib/maintenance";
import { runInventoryDailyAlerts } from "@/modules/inventory/inventory-alerts.service";
import { runLibraryDailyAlerts } from "@/modules/library/library-alerts.service";
import { runSchoolDocsDailyAlerts } from "@/modules/schooldocs/schooldocs-alerts.service";
import { runTransportDailyAlerts } from "@/modules/transport/transport-alerts.service";

export const dynamic = "force-dynamic";

/**
 * POST (or GET, which is what Vercel Cron sends) with `Authorization: Bearer $CRON_SECRET` (daily). Cleanup first, then the daily alert steps (Phase 7A-M3,
 * PHASE_7_PLAN §2.5). An alerts failure is logged by name and reported as a status — it never undoes or hides the
 * cleanup. Returns only counts.
 */
async function run(request: Request) {
  if (!isAuthorizedCron(request.headers.get("authorization"))) {
    return Response.json({ error: { code: "UNAUTHENTICATED", message: "Unauthorized." } }, { status: 401 });
  }
  let deleted: Awaited<ReturnType<typeof runCleanup>>;
  try {
    deleted = await runCleanup();
    console.info("[cron:cleanup]", JSON.stringify(deleted));
  } catch {
    return Response.json({ error: { code: "INTERNAL", message: "Cleanup failed." } }, { status: 503 });
  }
  // Each module's step runs on its own: one failing never skips or hides the other (logged by name only).
  const alerts: {
    transport: Awaited<ReturnType<typeof runTransportDailyAlerts>> | "failed";
    library: Awaited<ReturnType<typeof runLibraryDailyAlerts>> | "failed";
    inventory: Awaited<ReturnType<typeof runInventoryDailyAlerts>> | "failed";
    schooldocs: Awaited<ReturnType<typeof runSchoolDocsDailyAlerts>> | "failed";
  } = { transport: "failed", library: "failed", inventory: "failed", schooldocs: "failed" };
  try {
    alerts.transport = await runTransportDailyAlerts();
    if (alerts.transport.truncated) console.warn("[cron:alerts] transport: a 500-item window was full; the rest follow on later runs");
  } catch (e) {
    console.error("[cron:alerts] transport failed", e instanceof Error ? e.name : "unknown");
  }
  try {
    alerts.library = await runLibraryDailyAlerts();
  } catch (e) {
    console.error("[cron:alerts] library failed", e instanceof Error ? e.name : "unknown");
  }
  try {
    alerts.inventory = await runInventoryDailyAlerts();
  } catch (e) {
    console.error("[cron:alerts] inventory failed", e instanceof Error ? e.name : "unknown");
  }
  try {
    alerts.schooldocs = await runSchoolDocsDailyAlerts();
  } catch (e) {
    console.error("[cron:alerts] schooldocs failed", e instanceof Error ? e.name : "unknown");
  }
  console.info("[cron:alerts]", JSON.stringify(alerts));
  return Response.json({ status: "ok", deleted, alerts });
}

export { run as GET, run as POST };
