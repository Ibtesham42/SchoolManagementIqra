import { describe, expect, it } from "vitest";
import { planRollover, rolloverCounts, type RolloverSource, type RolloverStudentFacts, type RolloverTargetRoute } from "@/modules/transport/rollover.rules";

/** Phase 7A-M5 (O10) — pure rollover planning: promoted only, same-coded routes / stops, seats, idempotent, ordered. */
const src = (studentId: string, fullName: string, over: Partial<RolloverSource> = {}): RolloverSource => ({ allocationId: `a-${studentId}`, studentId, fullName, routeCode: "R1", stopName: "Main Gate", mode: "BOTH", ...over });
const promoted = (over: Partial<RolloverStudentFacts> = {}): RolloverStudentFacts => ({ promoted: true, targetEnrollment: { status: "ACTIVE", enrolledOn: "2031-04-01" }, hasTransportInTarget: false, ...over });
const route = (over: Partial<RolloverTargetRoute> = {}): RolloverTargetRoute => ({ id: "r1", code: "R1", isActive: true, limit: 2, taken: { PICKUP: 0, DROP: 0 }, stops: [{ id: "s1", name: "Main Gate", isActive: true }], ...over });
const START = "2031-04-01";
const plan = (sources: RolloverSource[], facts: Record<string, RolloverStudentFacts>, routes: RolloverTargetRoute[] = [route()], start = START) => planRollover(sources, new Map(Object.entries(facts)), routes, start);
const outcome = (items: ReturnType<typeof plan>) => items.map((i) => (i.outcome === "COPY" ? `${i.source.studentId}:COPY:${i.routeId}:${i.stopId}:${i.startOn}` : `${i.source.studentId}:${i.reason}`));

describe("planRollover", () => {
  it("copies a promoted, enrolled student onto the same-coded route and same-named stop (case / spacing ignored)", () => {
    expect(outcome(plan([src("x", "Asha", { stopName: "  main   GATE " })], { x: promoted() }))).toEqual(["x:COPY:r1:s1:2031-04-01"]);
  });

  it("promoted only: detained / leaving / undecided students are skipped", () => {
    const items = plan([src("d", "Dev"), src("u", "Uma")], { d: promoted({ promoted: false }) });
    expect(outcome(items)).toEqual(["d:NOT_PROMOTED", "u:NOT_PROMOTED"]);
  });

  it("the next-session enrollment must exist and be ACTIVE", () => {
    const items = plan([src("a", "A"), src("b", "B")], { a: promoted({ targetEnrollment: null }), b: promoted({ targetEnrollment: { status: "LEFT", enrolledOn: START } }) });
    expect(outcome(items)).toEqual(["a:NOT_ENROLLED", "b:NOT_ENROLLED"]);
  });

  it("idempotent: a student who has or had transport in the next session (LIVE or ENDED) is not copied again", () => {
    expect(outcome(plan([src("x", "X")], { x: promoted({ hasTransportInTarget: true }) }))).toEqual(["x:ALREADY_ALLOCATED"]);
  });

  it("no route with the code, an inactive route, or no active stop with the name → skipped", () => {
    const items = plan(
      [src("a", "A", { routeCode: "R9" }), src("b", "B", { routeCode: "R2" }), src("c", "C", { stopName: "Old Stop" }), src("d", "D", { stopName: "Closed Stop" })],
      { a: promoted(), b: promoted(), c: promoted(), d: promoted() },
      [route({ stops: [{ id: "s1", name: "Main Gate", isActive: true }, { id: "s2", name: "Closed Stop", isActive: false }] }), route({ id: "r2", code: "R2", isActive: false })],
    );
    expect(outcome(items)).toEqual(["a:NO_ROUTE", "b:NO_ROUTE", "c:NO_STOP", "d:NO_STOP"]);
  });

  it("seats: counted from the target's current seats plus earlier copies, per direction, in name order", () => {
    // limit 2, one pick-up seat already taken: BOTH (Asha) fits → pick-up full; PICKUP (Bela) refused; DROP (Chen) fits.
    const items = plan(
      [src("c", "Chen", { mode: "DROP" }), src("b", "Bela", { mode: "PICKUP" }), src("a", "Asha", { mode: "BOTH" })],
      { a: promoted(), b: promoted(), c: promoted() },
      [route({ taken: { PICKUP: 1, DROP: 0 } })],
    );
    expect(outcome(items)).toEqual(["a:COPY:r1:s1:2031-04-01", "b:ROUTE_FULL", "c:COPY:r1:s1:2031-04-01"]);
  });

  it("a route without a vehicle has no seats", () => {
    expect(outcome(plan([src("x", "X")], { x: promoted() }, [route({ limit: 0 })]))).toEqual(["x:ROUTE_FULL"]);
  });

  it("starts on the requested date, never before the next-session enrollment began", () => {
    const items = plan([src("late", "Late"), src("early", "Early")], { late: promoted({ targetEnrollment: { status: "ACTIVE", enrolledOn: "2031-05-10" } }), early: promoted() }, [route()], "2031-04-15");
    expect(outcome(items)).toEqual(["early:COPY:r1:s1:2031-04-15", "late:COPY:r1:s1:2031-05-10"]);
  });

  it("deterministic: the same input in any order gives the same plan; the input is not mutated", () => {
    const sources = [src("b", "Bela"), src("a", "Asha"), src("c", "Asha")];
    const facts = { a: promoted(), b: promoted(), c: promoted() };
    const routes = [route({ limit: 2 })];
    const first = outcome(plan(sources, facts, routes));
    expect(outcome(plan([...sources].reverse(), facts, routes))).toEqual(first);
    expect(first).toEqual(["a:COPY:r1:s1:2031-04-01", "c:COPY:r1:s1:2031-04-01", "b:ROUTE_FULL"]); // same name → by id
    expect(routes[0].taken).toEqual({ PICKUP: 0, DROP: 0 });
  });

  it("a re-run after a full rollover copies nothing (all ALREADY_ALLOCATED)", () => {
    const sources = [src("a", "A"), src("b", "B")];
    const first = plan(sources, { a: promoted(), b: promoted() });
    expect(rolloverCounts(first).copy).toBe(2);
    const again = plan(sources, { a: promoted({ hasTransportInTarget: true }), b: promoted({ hasTransportInTarget: true }) });
    expect(rolloverCounts(again)).toEqual({ copy: 0, skip: { NOT_PROMOTED: 0, NOT_ENROLLED: 0, ALREADY_ALLOCATED: 2, NO_ROUTE: 0, NO_STOP: 0, ROUTE_FULL: 0 } });
  });
});
