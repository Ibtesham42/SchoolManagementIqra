import { requireAuth } from "@/lib/auth/context";
import { fromError } from "@/lib/action-state";
import { formatDateOnly } from "@/lib/format";
import { canEditTransportSettings } from "@/modules/settings/settings.service";
import { previewRollover, rolloverSessions } from "@/modules/transport/rollover.service";
import { canManageTransport } from "@/modules/transport/transport.policy";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ConfirmAction } from "@/components/erp/confirm-action";
import { NotPermitted } from "@/components/erp/not-permitted";
import { PageHeader } from "@/components/erp/page-header";
import { confirmRolloverAction } from "../actions-m5";
import { TransportTabs } from "../transport-tabs";

export const metadata = { title: "Transport for the next session" };

const day = (d: string) => formatDateOnly(new Date(`${d}T00:00:00.000Z`));
const one = (v: string | string[] | undefined) => (typeof v === "string" ? v.slice(0, 40) : "");
const MODE = { BOTH: "Pick-up and drop", PICKUP: "Pick-up only", DROP: "Drop only" } as const;
const select = "h-11 w-full rounded-lg border border-input bg-background px-3 text-base sm:pointer-fine:h-9 sm:text-sm";

/**
 * Phase 7A-M5 (O10) — copy this session's transport to promoted students in the next session. Preview first (exactly
 * what confirm would do now), then confirm; re-running copies nobody twice. transport.manage only.
 */
export default async function TransportRolloverPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const ctx = await requireAuth();
  if (!canManageTransport(ctx)) return <NotPermitted />;
  const sp = await searchParams;
  const sessions = await rolloverSessions(ctx);
  // Defaults: from = the newest non-planned session; to = the session that starts right after it.
  const byStart = [...sessions].sort((a, b) => a.startDate.localeCompare(b.startDate));
  const defFrom = [...byStart].reverse().find((s) => s.status !== "PLANNED") ?? byStart[0];
  const from = sessions.find((s) => s.id === one(sp.from)) ?? defFrom;
  const to = sessions.find((s) => s.id === one(sp.to)) ?? byStart.find((s) => from && s.startDate > from.startDate);
  const startOn = /^\d{4}-\d{2}-\d{2}$/.test(one(sp.startOn)) ? one(sp.startOn) : null;
  let preview: Awaited<ReturnType<typeof previewRollover>> | null = null;
  let error: string | null = null;
  if (from && to && one(sp.go) === "1") {
    try {
      preview = await previewRollover(ctx, { fromSessionId: from.id, toSessionId: to.id, startOn });
    } catch (e) {
      error = fromError(e).error ?? "The preview failed. Please try again.";
    }
  }
  const skipped = preview?.rows.filter((r) => r.outcome === "SKIP") ?? [];
  const copies = preview?.rows.filter((r) => r.outcome === "COPY") ?? [];
  return (
    <div className="mx-auto grid max-w-5xl gap-4">
      <PageHeader title="Transport for the next session" description="Copy this session's transport to students promoted into the next session: same route code, same stop name, same pick-up / drop. Detained and leaving students are not copied." />
      <TransportTabs current="rollover" manage={canEditTransportSettings(ctx)} rollover />
      {sessions.length < 2 ? (
        <Alert>
          <AlertDescription>Create the next academic session, its routes and stops first.</AlertDescription>
        </Alert>
      ) : (
        <form method="get" action="/erp/transport/rollover" className="grid gap-3 rounded-lg border p-3 sm:grid-cols-[1fr_1fr_1fr_auto] sm:items-end">
          <input type="hidden" name="go" value="1" />
          <label className="grid gap-1.5 text-sm font-medium" htmlFor="ro-from">
            Copy from
            <select id="ro-from" name="from" defaultValue={from?.id} className={select}>
              {sessions.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name} ({s.status.toLowerCase()})
                </option>
              ))}
            </select>
          </label>
          <label className="grid gap-1.5 text-sm font-medium" htmlFor="ro-to">
            Next session
            <select id="ro-to" name="to" defaultValue={to?.id} className={select}>
              {sessions.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name} ({s.status.toLowerCase()})
                </option>
              ))}
            </select>
          </label>
          <label className="grid gap-1.5 text-sm font-medium" htmlFor="ro-start">
            Transport starts (optional)
            <input id="ro-start" name="startOn" type="date" defaultValue={startOn ?? ""} className={select} />
          </label>
          <button type="submit" className="min-h-11 rounded-lg border px-4 text-sm font-medium hover:bg-muted sm:pointer-fine:min-h-9">
            Preview
          </button>
        </form>
      )}
      {error && (
        <Alert variant="destructive" role="alert">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      {preview && (
        <>
          <Card>
            <CardHeader>
              <CardTitle>
                <h2>
                  {preview.counts.copy} to copy · {skipped.length} skipped
                </h2>
              </CardTitle>
              <CardDescription>
                From {preview.from.name} to {preview.to.name}, starting {day(preview.startOn)} (or the day a student&apos;s enrollment begins, if later). Transport fees are added to the next session&apos;s installments that are not invoiced yet.
              </CardDescription>
            </CardHeader>
            <CardContent className="grid gap-3">
              {preview.routes.length > 0 && (
                <ul className="grid gap-2 sm:grid-cols-2">
                  {preview.routes.map((r) => (
                    <li key={r.code} className="rounded-lg border p-3 text-sm">
                      <span className="font-medium">{r.code}</span>
                      {!r.isActive && " (inactive)"} — {r.limit} seats; pick-up {r.taken.PICKUP} + {r.planned.PICKUP}, drop {r.taken.DROP} + {r.planned.DROP} (now + copied)
                    </li>
                  ))}
                </ul>
              )}
              {preview.counts.copy > 0 ? (
                <ConfirmAction
                  label={`Copy transport for ${preview.counts.copy} student${preview.counts.copy === 1 ? "" : "s"}`}
                  title="Copy transport to the next session?"
                  description={`${preview.counts.copy} promoted students get transport in ${preview.to.name}. Seats are checked again as they are copied; anyone who no longer fits is skipped. Running it again copies nobody twice.`}
                  confirmLabel="Copy transport"
                  variant="default"
                  action={confirmRolloverAction}
                  fields={{ fromSessionId: preview.from.id, toSessionId: preview.to.id, startOn: startOn ?? "" }}
                />
              ) : (
                <p className="text-sm text-muted-foreground">Nobody to copy.</p>
              )}
            </CardContent>
          </Card>
          {copies.length > 0 && (
            <Card>
              <CardHeader>
                <CardTitle>
                  <h2>Will be copied</h2>
                </CardTitle>
              </CardHeader>
              <CardContent>
                <ul className="grid gap-2">
                  {copies.map((r) => (
                    <li key={r.studentId} className="rounded-lg border p-3 text-sm">
                      <span className="font-medium">
                        {r.fullName} ({r.studentCode})
                      </span>{" "}
                      · {r.routeCode} · {r.stopName} · {MODE[r.mode]} · from {day(r.startOn!)}
                    </li>
                  ))}
                </ul>
              </CardContent>
            </Card>
          )}
          {skipped.length > 0 && (
            <Card>
              <CardHeader>
                <CardTitle>
                  <h2>Skipped</h2>
                </CardTitle>
                <CardDescription>Give these students transport by hand on the Students tab if they still need it.</CardDescription>
              </CardHeader>
              <CardContent>
                <ul className="grid gap-2">
                  {skipped.map((r) => (
                    <li key={r.studentId} className="grid gap-1 rounded-lg border p-3 text-sm">
                      <span>
                        <span className="font-medium">
                          {r.fullName} ({r.studentCode})
                        </span>{" "}
                        · {r.routeCode} · {r.stopName}
                      </span>
                      <span>
                        <Badge variant="secondary">{r.reasonLabel}</Badge>
                      </span>
                    </li>
                  ))}
                </ul>
              </CardContent>
            </Card>
          )}
        </>
      )}
    </div>
  );
}
