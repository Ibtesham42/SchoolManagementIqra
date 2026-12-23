/**
 * KI-132: a suite can pass, report a complete cleanup and still leave a row its cleanup never knew about. The Stage 2
 * runner (stage2-runner.ts) therefore takes a read-only snapshot (e2e-baseline.test.ts) after EVERY file and compares it
 * with the snapshot from before the run. Any unexplained difference, in row counts or in content, stops the run.
 */
export interface Snapshot {
  readOnly: string;
  tables: Record<string, { count: number; hash: string; content?: string }>;
  auditLog: { maxId: string; hashUpToMax: string; hashUpToBase?: string };
  ki125: Record<string, { count: number; hash: string }>;
  currentSession: string | null;
}

/** The only tables whose row count may differ: append-only or shared counters that a cleanup never deletes (run-closure.ts). */
const MAY_GROW = new Set(["audit_log", "sequence_counter", "usage_counter"]);
/** Expiring counters: the app also purges old ones, so the count may move either way. Their values change by design. */
const MAY_CHANGE = new Set(["rate_limit_bucket"]);

export function compareSnapshots(before: Snapshot, after: Snapshot): { stops: string[]; notes: string[] } {
  const stops: string[] = [];
  const notes: string[] = [];
  if (before.readOnly !== "on" || after.readOnly !== "on") stops.push("a snapshot was not read-only");
  const names = [...new Set([...Object.keys(before.tables), ...Object.keys(after.tables)])].sort();
  if (names.length === 0) stops.push("the snapshots list no tables");
  for (const t of names) {
    const b = before.tables[t];
    const a = after.tables[t];
    if (!b || !a) {
      stops.push(`${t}: the table is ${b ? "missing after" : "new since"} the first snapshot`);
      continue;
    }
    const diff = a.count - b.count;
    const text = `${t}: ${b.count} → ${a.count} rows`;
    if (diff !== 0) {
      const allowed = MAY_CHANGE.has(t) || (MAY_GROW.has(t) && diff > 0);
      (allowed ? notes : stops).push(allowed ? text : `${text} (unexplained)`);
    } else if (a.hash !== b.hash) {
      if (MAY_CHANGE.has(t) || t === "sequence_counter" || t === "usage_counter") notes.push(`${t}: same count, values moved`);
      else if (a.content !== undefined && a.content === b.content) notes.push(`${t}: rows touched (updated_at only), content identical`);
      else stops.push(`${t}: same count, changed content (unexplained)`);
    }
  }
  if (Object.keys(before.ki125).length === 0 || JSON.stringify(before.ki125) !== JSON.stringify(after.ki125)) stops.push("KI-125 rows differ");
  if (after.auditLog.hashUpToBase === undefined || after.auditLog.hashUpToBase !== before.auditLog.hashUpToMax) stops.push("earlier audit rows differ or were not compared");
  if (after.currentSession !== before.currentSession) stops.push(`current session: ${before.currentSession} → ${after.currentSession}`);
  return { stops, notes };
}
