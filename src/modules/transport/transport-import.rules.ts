import { dataRows, InFileKeys, isIsoDate, matchHeader, ProblemList, type ImportTable } from "@/lib/import/flow";
import { canonicalRouteCode, directionsOf, fullDirections, nameKeyOf, type Direction, type TransportMode } from "./transport-rules";

/**
 * Phase 7F-M3 — pure planning of the go-live transport allocation import (O31, ADR-056). No I/O.
 * One row per student of the chosen session: Student ID, Route Code, Stop (by name), Mode, optional Start On. The same
 * rules as one allocation (createAllocation): an ACTIVE enrollment, an active route of the session with an active stop,
 * a start date inside the session and not before the student joined, and the O6 seat block — counted cumulatively over
 * the file. Idempotent: a student who already has transport in the session (LIVE or ended) is skipped.
 */
export const TRANSPORT_IMPORT_HEADER = ["Student ID", "Route Code", "Stop", "Mode", "Start On"] as const;
const REQUIRED = ["Student ID", "Route Code", "Stop", "Mode"] as const;
export const TRANSPORT_IMPORT_EXAMPLE: readonly string[] = ["(example — delete this row) STU2026000001", "R1", "Main gate", "Both", ""];

const MODES: Record<string, TransportMode> = { both: "BOTH", "pick-up": "PICKUP", pickup: "PICKUP", "pick up": "PICKUP", drop: "DROP" };
export const canonicalStudentCode = (raw: string) => raw.normalize("NFKC").toUpperCase().replace(/\s+/g, "");

export interface ImportEnrollment {
  studentId: string;
  status: string;
  enrolledOn: string;
}
export interface ImportRoute {
  id: string;
  code: string;
  isActive: boolean;
  limit: number;
  taken: Record<Direction, number>;
  stops: readonly { id: string; name: string; isActive: boolean }[];
}
export interface TransportImportContext {
  session: { name: string; startDate: string; endDate: string; closed: boolean };
  /** By canonical student code. */
  enrollments: ReadonlyMap<string, ImportEnrollment>;
  /** Student ids that already have transport (LIVE or ended) in the session. */
  hasTransport: ReadonlySet<string>;
  routes: readonly ImportRoute[];
  /** Plan only these data-row numbers (a confirm batch); all rows when absent. */
  onlyRows?: ReadonlySet<number>;
}
export interface PlannedAllocation {
  row: number;
  studentId: string;
  routeId: string;
  stopId: string;
  mode: TransportMode;
  startOn: string;
}
export interface TransportImportPlan {
  fileProblem: string | null;
  problems: { row: number; message: string }[];
  allocations: PlannedAllocation[];
  counts: { rows: number; allocations: number; skipped: number };
}

export function planTransportImport(table: ImportTable, input: TransportImportContext): TransportImportPlan {
  const empty = (fileProblem: string): TransportImportPlan => ({ fileProblem, problems: [], allocations: [], counts: { rows: 0, allocations: 0, skipped: 0 } });
  const match = matchHeader(table, TRANSPORT_IMPORT_HEADER, REQUIRED);
  if (match.problem) return empty(match.problem);
  if (input.session.closed) return empty("This academic session is closed.");
  const routes = new Map(input.routes.map((r) => [r.code, { ...r, taken: { ...r.taken } }]));
  const problems = new ProblemList();
  const seen = new InFileKeys();
  const allocations: PlannedAllocation[] = [];
  let rows = 0;
  let skipped = 0;
  for (const { rowNo, get } of dataRows(table, match, TRANSPORT_IMPORT_HEADER)) {
    if (input.onlyRows && !input.onlyRows.has(rowNo)) continue;
    rows++;
    const bad = (m: string) => problems.add(rowNo, m);
    const code = canonicalStudentCode(get("Student ID"));
    if (!code) { bad("Enter the student ID."); continue; }
    const first = seen.seen(code, rowNo);
    if (first !== null) { bad(`Student ${code} is also on row ${first}. One row per student.`); continue; }
    const e = input.enrollments.get(code);
    if (!e) { bad(`No student ${code} is enrolled in ${input.session.name}.`); continue; }
    if (input.hasTransport.has(e.studentId)) { skipped++; continue; }
    if (e.status !== "ACTIVE") { bad(`Student ${code} is not currently enrolled (they have left or moved on).`); continue; }
    const routeCode = canonicalRouteCode(get("Route Code"));
    const route = routeCode ? routes.get(routeCode) : undefined;
    if (!route) { bad(`No route ${get("Route Code")} in ${input.session.name}.`); continue; }
    if (!route.isActive) { bad(`Route ${route.code} is inactive.`); continue; }
    const stop = route.stops.find((s) => nameKeyOf(s.name) === nameKeyOf(get("Stop")));
    if (!stop || !stop.isActive) { bad(`Route ${route.code} has no active stop named "${get("Stop")}".`); continue; }
    const mode = MODES[get("Mode").toLowerCase().replace(/\s+/g, " ")];
    if (!mode) { bad("Mode must be Both, Pick-up or Drop."); continue; }
    const given = get("Start On");
    const startOn = given || (e.enrolledOn > input.session.startDate ? e.enrolledOn : input.session.startDate);
    if (given && !isIsoDate(given)) { bad("Start On must be a date like 2026-04-01."); continue; }
    if (startOn < input.session.startDate || startOn > input.session.endDate) { bad(`Start On must be inside ${input.session.name}.`); continue; }
    if (startOn < e.enrolledOn) { bad(`Start On is before student ${code} joined (${e.enrolledOn}).`); continue; }
    if (route.limit === 0) { bad(`Route ${route.code} has no vehicle yet, so it has no seats.`); continue; }
    const full = fullDirections(route.limit, route.taken, mode);
    if (full.length) { bad(`Route ${route.code} is full for ${full.map((d) => (d === "PICKUP" ? "pick-up" : "drop")).join(" and ")} (${route.limit} seats), counting the rows above.`); continue; }
    for (const d of directionsOf(mode)) route.taken[d] += 1;
    allocations.push({ row: rowNo, studentId: e.studentId, routeId: route.id, stopId: stop.id, mode, startOn });
  }
  if (rows === 0) return empty("The file has no rows to import.");
  return { fileProblem: null, problems: problems.problems, allocations, counts: { rows, allocations: allocations.length, skipped } };
}

/** The student codes the file mentions (what the service must look up), and the data-row numbers in file order. */
export function transportImportLookups(table: ImportTable): { codes: string[]; rowNos: number[]; codeOfRow: Map<number, string> } {
  const match = matchHeader(table, TRANSPORT_IMPORT_HEADER, REQUIRED);
  if (match.problem) return { codes: [], rowNos: [], codeOfRow: new Map() };
  const codeOfRow = new Map<number, string>();
  for (const { rowNo, get } of dataRows(table, match, TRANSPORT_IMPORT_HEADER)) codeOfRow.set(rowNo, canonicalStudentCode(get("Student ID")));
  return { codes: [...new Set([...codeOfRow.values()].filter(Boolean))], rowNos: [...codeOfRow.keys()], codeOfRow };
}
