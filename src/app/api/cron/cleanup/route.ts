import { isAuthorizedCron, runCleanup } from "@/lib/maintenance";
import { runTransportDailyAlerts } from "@/modules/transport/transport-alerts.service";

export const dynamic = "force-dynamic";

/**
 * POST with `Authorization: Bearer $CRON_SECRET` (daily). Cleanup first, then the daily alert steps (Phase 7A-M3,
 * PHASE_7_PLAN §2.5). An alerts failure is logged by name and reported as a status — it never undoes or hides the
 * cleanup. Returns only counts.
 */
export async function POST(request: Request) {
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
  let alerts: { transport: Awaited<ReturnType<typeof runTransportDailyAlerts>> | "failed" };
  try {
    alerts = { transport: await runTransportDailyAlerts() };
    console.info("[cron:alerts]", JSON.stringify(alerts));
    if (alerts.transport !== "failed" && alerts.transport.truncated) console.warn("[cron:alerts] transport: a 500-item window was full; the rest follow on later runs");
  } catch (e) {
    console.error("[cron:alerts] transport failed", e instanceof Error ? e.name : "unknown");
    alerts = { transport: "failed" };
  }
  return Response.json({ status: "ok", deleted, alerts });
}
