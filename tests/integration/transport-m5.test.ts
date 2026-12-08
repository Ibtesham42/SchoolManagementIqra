import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { integrationEnabled } from "../test-scope";

/**
 * Phase 7A-M5 against real Postgres (Test branch only, S-05 guard). PHASE_7_PLAN row 7A-M5:
 * - rollover: preview = confirm; PROMOTED only; same-coded route + same-named stop (case ignored); capacity-checked per
 *   direction, also against a manual allocation racing the confirm; idempotent re-run; copies get next-session charges;
 * - reconciliation: clean after the rollover and after a simulated term (invoices issued, fare change, an allocation
 *   ended, an invoice cancelled); a removed charge is reported and the re-sync fixes it;
 * - leavers: only LEFT enrollments (not promoted ones); bulk end on the leaving date; others refused;
 * - utilization / stop counts match the seats; RBAC; CSV formula-safe, audited without data.
 * Synthetic data only; everything removed in afterAll.
 */
const enabled = integrationEnabled();

const load = async () => ({
  ...(await import("@/lib/db")),
  ...(await import("@/lib/auth/session")),
  ...(await import("@/modules/fees/setup.service")),
  ...(await import("@/modules/fees/invoices.service")),
  ...(await import("@/modules/settings/settings.service")),
  ...(await import("@/modules/transport/vehicles.service")),
  ...(await import("@/modules/transport/fare-slabs.service")),
  ...(await import("@/modules/transport/routes.service")),
  ...(await import("@/modules/transport/allocations.service")),
  ...(await import("@/modules/transport/rollover.service")),
  ...(await import("@/modules/transport/transport-reports.service")),
});
const m = enabled ? await load() : (null as unknown as Awaited<ReturnType<typeof load>>);

describe.skipIf(!enabled)("Transport 7A-M5 rollover, leavers, reports (integration)", () => {
  const run = `t5${Date.now().toString(36)}`;
  const tag = Math.random().toString(36).slice(2, 6).toUpperCase().replace(/[^A-Z0-9]/g, "Q");
  const Y = 2100 + Math.floor(Math.random() * 700);
  const d = (s: string) => new Date(`${s}T00:00:00.000Z`);
  type Ctx = NonNullable<Awaited<ReturnType<typeof m.validateSessionToken>>>;
  let manager: Ctx, accountant: Ctx, librarian: Ctx;
  let s1 = "", s2 = "", prior = "", c6 = "", c7 = "", sec1 = "", sec2c7 = "", sec2c6 = "", q1 = "", q2 = "", tui = "", slab2 = "";
  const students: string[] = [];
  const stopsS1: Record<string, string> = {};
  const stopsS2: Record<string, string> = {};
  const routesS1: Record<string, string> = {};
  const routesS2: Record<string, string> = {};
  const vehicles: string[] = [];
  let manualStudent = "";
  let transportCategoryExisted = true;
  let formatsBefore: { feeReceipt: string | null; feeInvoice: string | null } = { feeReceipt: null, feeInvoice: null };
  let previewed: Awaited<ReturnType<typeof m.previewRollover>>;

  async function user(suffix: string, roleKey: string) {
    const role = await m.prisma.role.findUniqueOrThrow({ where: { key: roleKey } });
    return m.prisma.user.create({ data: { username: `${run}-${suffix}`, displayName: `Synthetic ${suffix}`, passwordHash: "x", roles: { create: { roleId: role.id } } } });
  }
  const login = async (id: string) => (await m.validateSessionToken((await m.createSession(id, { long: false })).token))!;
  const charges = (studentId: string, sessionId = s2) =>
    m.prisma.studentFeeCharge.findMany({ where: { studentId, academicSessionId: sessionId, source: "TRANSPORT", deletedAt: null }, orderBy: { installment: { dueOn: "asc" } }, select: { id: true, installmentId: true, amount: true, invoiceItem: { select: { id: true } } } });
  const liveIn = (sessionId: string, studentId: string) => m.prisma.studentTransport.findFirst({ where: { academicSessionId: sessionId, studentId, status: "LIVE" }, select: { id: true, version: true, routeId: true, stopId: true, startOn: true, mode: true } });
  const rollover = { fromSessionId: "", toSessionId: "", startOn: null as string | null };

  beforeAll(async () => {
    await (await import("./catalog-setup")).ensureCatalog();
    transportCategoryExisted = (await m.prisma.feeCategory.count({ where: { code: "TRANSPORT" } })) > 0;
    manager = await login((await user("tm", "TRANSPORT_MANAGER")).id);
    accountant = await login((await user("acc", "ACCOUNTANT")).id);
    librarian = await login((await user("lib", "LIBRARIAN")).id);
    formatsBefore = await m.getFeeNumberFormats(accountant);
    await m.updateFeeNumberFormats(await login((await user("fmt", "SCHOOL_ADMIN")).id), { feeReceipt: `R${tag}/{SEQ:5}`, feeInvoice: `I${tag}/{SEQ:5}` });
    prior = (await m.prisma.academicSession.create({ data: { name: `${run}-${Y - 1}`, startDate: d(`${Y - 1}-04-01`), endDate: d(`${Y}-03-31`), status: "CLOSED" } })).id;
    s1 = (await m.prisma.academicSession.create({ data: { name: `${run}-${Y}`, startDate: d(`${Y}-04-01`), endDate: d(`${Y + 1}-03-31`), status: "ACTIVE" } })).id;
    s2 = (await m.prisma.academicSession.create({ data: { name: `${run}-${Y + 1}`, startDate: d(`${Y + 1}-04-01`), endDate: d(`${Y + 2}-03-31`), status: "PLANNED" } })).id;
    Object.assign(rollover, { fromSessionId: s1, toSessionId: s2 });
    c6 = (await m.prisma.schoolClass.create({ data: { code: `${tag}C6`, name: `${run} six`, nameKey: `${run} six`, numericLevel: 6 } })).id;
    c7 = (await m.prisma.schoolClass.create({ data: { code: `${tag}C7`, name: `${run} seven`, nameKey: `${run} seven`, numericLevel: 7 } })).id;
    sec1 = (await m.prisma.section.create({ data: { academicSessionId: s1, classId: c6, name: "A", nameKey: "a", code: `${tag}C6-A`, capacity: 40 } })).id;
    sec2c7 = (await m.prisma.section.create({ data: { academicSessionId: s2, classId: c7, name: "A", nameKey: "a", code: `${tag}C7-A`, capacity: 40 } })).id;
    sec2c6 = (await m.prisma.section.create({ data: { academicSessionId: s2, classId: c6, name: "A", nameKey: "a", code: `${tag}C6-A`, capacity: 40 } })).id;
    for (let n = 0; n < 10; n++) {
      const s = await m.prisma.student.create({
        data: { studentCode: `${tag}-R5-${n}`, admissionNo: `${tag}-A5-${n}`, firstName: "Synthetic", fullName: `Synthetic Rider ${n}`, fullNameNormalized: `synthetic rider ${n}`, dob: d("2090-06-01"), gender: "OTHER", admissionDate: d(`${Y}-04-01`), admittedSessionId: prior },
      });
      students.push(s.id);
      await m.prisma.studentEnrollment.create({ data: { studentId: s.id, academicSessionId: s1, sectionId: sec1, enrolledOn: d(`${Y}-04-01`) } });
    }
    // A new admission of the next session (the manual allocation that races the rollover).
    manualStudent = (
      await m.prisma.student.create({
        data: { studentCode: `${tag}-R5-M`, admissionNo: `${tag}-A5-M`, firstName: "Synthetic", fullName: "Synthetic Newcomer", fullNameNormalized: "synthetic newcomer", dob: d("2090-06-01"), gender: "OTHER", admissionDate: d(`${Y + 1}-04-01`), admittedSessionId: s2 },
      })
    ).id;
    await m.prisma.studentEnrollment.create({ data: { studentId: manualStudent, academicSessionId: s2, sectionId: sec2c7, enrolledOn: d(`${Y + 1}-04-01`) } });
    // Next-session fees: tuition for class 7, two installments.
    tui = (await m.createFeeCategory(accountant, { code: `${tag}TUI`, name: `${run} Tuition`, kind: "REGULAR", appliesTo: "ALL" }))!.id;
    q1 = (await m.createFeeInstallment(accountant, { academicSessionId: s2, name: "Q1", dueOn: `${Y + 1}-04-10`, sortOrder: 0 }))!.id;
    q2 = (await m.createFeeInstallment(accountant, { academicSessionId: s2, name: "Q2", dueOn: `${Y + 1}-10-10`, sortOrder: 1 }))!.id;
    await m.createFeeStructure(accountant, { academicSessionId: s2, classId: c7, name: "Seven", items: [q1, q2].map((installmentId) => ({ categoryId: tui, installmentId, amount: "1000.00" })) });
    // Vehicles: 5 seats for this session; 3 seats on next session's R1.
    for (const [k, seats] of [["a", 5], ["b", 5], ["c", 5], ["d", 3], ["e", 5]] as const) {
      vehicles.push((await m.createVehicle(manager, { registrationNo: `ZY${tag}${seats}${k.toUpperCase()}${vehicles.length}`, label: `Bus ${k} ${run}`, kind: "VAN", seatingCapacity: seats, ownership: "OWNED", contractorName: null })).id);
    }
    const slab1 = (await m.createFareSlab(manager, { academicSessionId: s1, name: `Zone ${run}`, amount: "1000.00", oneWayAmount: "600.00" })).id;
    slab2 = (await m.createFareSlab(manager, { academicSessionId: s2, name: `Zone ${run}`, amount: "1600.00", oneWayAmount: "900.00" })).id;
    const route = async (sessionId: string, code: string, vehicleId: string) => (await m.createRoute(manager, { academicSessionId: sessionId, code: `${tag}${code}`, name: `Route ${code}`, vehicleId, driverCrewId: null, attendantCrewId: null, seatCap: null })).id;
    const stop = async (routeId: string, name: string, slab: string) => (await m.createStop(manager, { routeId, name, pickupTime: "07:10", dropTime: "14:20", fareSlabId: slab })).id;
    routesS1.R1 = await route(s1, "R1", vehicles[0]);
    routesS1.R2 = await route(s1, "R2", vehicles[1]);
    routesS1.R9 = await route(s1, "R9", vehicles[2]);
    stopsS1.main = await stop(routesS1.R1, "Main Gate", slab1);
    stopsS1.market = await stop(routesS1.R1, "Market", slab1);
    stopsS1.hill = await stop(routesS1.R2, "Hill", slab1);
    stopsS1.lake = await stop(routesS1.R9, "Lake", slab1);
    routesS2.R1 = await route(s2, "R1", vehicles[3]); // 3 seats
    routesS2.R2 = await route(s2, "R2", vehicles[4]);
    stopsS2.main = await stop(routesS2.R1, "main  gate", slab2); // same stop, other case / spacing
    stopsS2.market = await stop(routesS2.R1, "Market", slab2);
    stopsS2.hilltop = await stop(routesS2.R2, "Hill Top", slab2); // renamed → NO_STOP
    // This session's allocations (while every enrollment is ACTIVE).
    const alloc = (i: number, routeId: string, stopId: string, mode: "BOTH" | "PICKUP" | "DROP" = "BOTH") => m.createAllocation(manager, { studentId: students[i], academicSessionId: s1, routeId, stopId, mode, startOn: `${Y}-04-01` });
    for (const i of [0, 1, 3]) await alloc(i, routesS1.R1, stopsS1.main);
    await alloc(4, routesS1.R1, stopsS1.market, "PICKUP");
    await alloc(5, routesS1.R1, stopsS1.market, "DROP");
    await alloc(2, routesS1.R2, stopsS1.hill);
    await alloc(6, routesS1.R9, stopsS1.lake);
    await alloc(7, routesS1.R2, stopsS1.hill);
    await alloc(8, routesS1.R2, stopsS1.hill);
    await alloc(9, routesS1.R2, stopsS1.hill);
    // Session end: 0–6 promoted to class 7 (confirmed); 7 detained (class 6 again); 8 undecided; 9 left in September.
    for (let i = 0; i < 8; i++) {
      const from = await m.prisma.studentEnrollment.findUniqueOrThrow({ where: { studentId_academicSessionId: { studentId: students[i], academicSessionId: s1 } }, select: { id: true } });
      const promote = i < 7;
      const next = await m.prisma.studentEnrollment.create({ data: { studentId: students[i], academicSessionId: s2, sectionId: promote ? sec2c7 : sec2c6, enrolledOn: d(`${Y + 1}-04-01`) }, select: { id: true } });
      await m.prisma.studentEnrollment.update({ where: { id: from.id }, data: { status: promote ? "PROMOTED" : "DETAINED" } });
      await m.prisma.promotionDecision.create({ data: { academicSessionId: s1, fromEnrollmentId: from.id, decision: promote ? "PROMOTE" : "DETAIN", toClassId: promote ? c7 : c6, status: "CONFIRMED", confirmedAt: new Date(), toEnrollmentId: next.id } });
    }
    await m.prisma.studentEnrollment.update({ where: { studentId_academicSessionId: { studentId: students[9], academicSessionId: s1 } }, data: { status: "LEFT", leftOn: d(`${Y}-09-30`) } });
  }, 300_000);

  afterAll(async () => {
    const { prisma } = m;
    if (!prisma) return;
    const sessions = [s1, s2, prior].filter(Boolean);
    await prisma.feeInvoiceItem.deleteMany({ where: { invoice: { academicSessionId: { in: sessions } } } });
    await prisma.feeInvoice.deleteMany({ where: { academicSessionId: { in: sessions } } });
    await prisma.studentFeeCharge.deleteMany({ where: { academicSessionId: { in: sessions } } });
    await prisma.studentTransport.deleteMany({ where: { academicSessionId: { in: sessions } } });
    await prisma.transportStop.deleteMany({ where: { academicSessionId: { in: sessions } } });
    await prisma.transportRoute.deleteMany({ where: { academicSessionId: { in: sessions } } });
    await prisma.transportFareSlab.deleteMany({ where: { academicSessionId: { in: sessions } } });
    await prisma.transportVehicle.deleteMany({ where: { id: { in: vehicles } } });
    await prisma.feeStructure.deleteMany({ where: { academicSessionId: { in: sessions } } });
    await prisma.feeInstallment.deleteMany({ where: { academicSessionId: { in: sessions } } });
    await prisma.feeCategory.deleteMany({ where: { code: { startsWith: tag } } });
    if (!transportCategoryExisted && (await prisma.studentFeeCharge.count({ where: { category: { code: "TRANSPORT" } } })) === 0 && (await prisma.feeInvoiceItem.count({ where: { category: { code: "TRANSPORT" } } })) === 0) {
      await prisma.feeCategory.deleteMany({ where: { code: "TRANSPORT" } });
    }
    await prisma.promotionDecision.deleteMany({ where: { academicSessionId: { in: sessions } } });
    await prisma.studentEnrollment.deleteMany({ where: { academicSessionId: { in: sessions } } });
    await prisma.student.deleteMany({ where: { id: { in: [...students, manualStudent].filter(Boolean) } } });
    await prisma.section.deleteMany({ where: { academicSessionId: { in: sessions } } });
    await prisma.schoolClass.deleteMany({ where: { id: { in: [c6, c7].filter(Boolean) } } });
    await prisma.academicSession.deleteMany({ where: { id: { in: sessions } } });
    const s = await prisma.schoolSetting.findUnique({ where: { id: "default" }, select: { idFormats: true } });
    if (s) {
      const f = { ...((s.idFormats ?? {}) as Record<string, unknown>) };
      for (const k of ["feeReceipt", "feeInvoice"] as const) {
        if (formatsBefore[k]) f[k] = formatsBefore[k];
        else delete f[k];
      }
      await prisma.schoolSetting.update({ where: { id: "default" }, data: { idFormats: f as object } });
    }
    await prisma.user.deleteMany({ where: { username: { startsWith: run } } });
    await prisma.$disconnect();
  }, 300_000);

  it("RBAC: rollover needs transport.manage; reports need transport.read; reconciliation needs transport.manage or fee.report", async () => {
    await expect(m.previewRollover(librarian, rollover)).rejects.toMatchObject({ name: "ForbiddenError" });
    await expect(m.previewRollover(accountant, rollover)).rejects.toMatchObject({ name: "ForbiddenError" });
    await expect(m.confirmRollover(accountant, rollover)).rejects.toMatchObject({ name: "ForbiddenError" });
    await expect(m.transportUtilization(librarian, s1)).rejects.toMatchObject({ name: "ForbiddenError" });
    await expect(m.transportReconciliation(librarian, s2)).rejects.toMatchObject({ name: "ForbiddenError" });
    await expect(m.exportTransportReport(librarian, { report: "utilization", academicSessionId: s1 })).rejects.toMatchObject({ name: "ForbiddenError" });
    await expect(m.endLeaverAllocations(accountant, { academicSessionId: s1, items: [{ id: "x".repeat(20), version: 1 }] })).rejects.toMatchObject({ name: "ForbiddenError" });
    expect((await m.transportReconciliation(accountant, s2)).applicable).toBe(true); // fee.report ALL + transport.read
  });

  it("preview: promoted only; same-coded route and same-named stop (case ignored); seats per direction; reasons listed", async () => {
    previewed = await m.previewRollover(manager, rollover);
    const by = new Map(previewed.rows.map((r) => [r.studentId, r.outcome === "COPY" ? "COPY" : r.reason]));
    expect(students.map((s) => by.get(s))).toEqual(["COPY", "COPY", "NO_STOP", "COPY", "ROUTE_FULL", "ROUTE_FULL", "NO_ROUTE", "NOT_PROMOTED", "NOT_PROMOTED", "NOT_PROMOTED"]);
    expect(previewed.counts.copy).toBe(3);
    expect(previewed.rows.find((r) => r.studentId === students[0])?.startOn).toBe(`${Y + 1}-04-01`);
    expect(previewed.routes.find((r) => r.code === `${tag}R1`)).toMatchObject({ limit: 3, taken: { PICKUP: 0, DROP: 0 }, planned: { PICKUP: 3, DROP: 3 } });
    expect(await m.prisma.studentTransport.count({ where: { academicSessionId: s2 } })).toBe(0); // the preview wrote nothing
  });

  it("confirm racing a manual allocation onto the same 3-seat route: never more than 3 seats; reasons as previewed; next-session charges", async () => {
    const [rolled, manual] = await Promise.allSettled([
      m.confirmRollover(manager, rollover, { batchSize: 2 }), // 5 batches: seats counted across committed batches
      m.createAllocation(manager, { studentId: manualStudent, academicSessionId: s2, routeId: routesS2.R1, stopId: stopsS2.main, mode: "BOTH", startOn: `${Y + 1}-04-01` }),
    ]);
    if (rolled.status === "rejected") throw rolled.reason; // the rollover itself must succeed (or say busy — not expected here)
    const manualOk = manual.status === "fulfilled";
    if (!manualOk) expect(["ConflictError", "ServiceBusyError"]).toContain((manual.reason as Error).name);
    const live = await m.prisma.studentTransport.findMany({ where: { academicSessionId: s2, routeId: routesS2.R1, status: "LIVE" }, select: { studentId: true, mode: true } });
    expect(live.length).toBeLessThanOrEqual(3); // all BOTH → 3 seats in each direction
    expect(rolled.value.copied + (manualOk ? 1 : 0)).toBe(3); // the seats are used, never exceeded
    expect(rolled.value.batches).toBe(5);
    // The non-capacity reasons are exactly the preview's.
    const reasons = new Map(rolled.value.skippedRows.map((r) => [r.studentId, r.reason]));
    for (const i of [2, 6, 7, 8, 9]) expect(reasons.get(students[i])).toBe(previewed.rows.find((r) => r.studentId === students[i])!.reason);
    // A copy keeps the stop (matched by name) and mode, starts on the next session's first day, and is billed there.
    const a0 = await liveIn(s2, students[0]);
    expect(a0).toMatchObject({ routeId: routesS2.R1, stopId: stopsS2.main, mode: "BOTH" });
    expect(a0!.startOn.toISOString().slice(0, 10)).toBe(`${Y + 1}-04-01`);
    expect((await charges(students[0])).map((c) => [c.installmentId, c.amount.toString()])).toEqual([
      [q1, "1600"],
      [q2, "1600"],
    ]);
    // This session's allocation is untouched (each session keeps its own).
    expect(await liveIn(s1, students[0])).not.toBeNull();
    // Audit: ids and counts only — never names.
    const auditRow = await m.prisma.auditLog.findFirstOrThrow({ where: { action: "transport.rollover", entityId: s2 }, orderBy: { at: "desc" }, select: { after: true } });
    expect(JSON.stringify(auditRow.after)).not.toMatch(/Synthetic|Rider/);
  }, 180_000);

  it("idempotent: a second confirm copies nobody and changes no charge", async () => {
    const before = await m.prisma.studentFeeCharge.count({ where: { academicSessionId: s2, source: "TRANSPORT", deletedAt: null } });
    const again = await m.confirmRollover(manager, rollover);
    expect(again.copied).toBe(0);
    expect(again.skippedRows.filter((r) => r.reason === "ALREADY_ALLOCATED").length).toBeGreaterThanOrEqual(2);
    expect(await m.prisma.studentFeeCharge.count({ where: { academicSessionId: s2, source: "TRANSPORT", deletedAt: null } })).toBe(before);
  }, 180_000);

  it("reconciliation: clean after the rollover and after a simulated term; a removed charge is reported and the re-sync fixes it", async () => {
    expect(await m.transportReconciliation(manager, s2)).toMatchObject({ applicable: true, rows: [] });
    // Simulated term: Q1 invoices issued, fare raised, one allocation ended mid-year, one Q1 invoice cancelled.
    expect((await m.issueInvoices(accountant, { academicSessionId: s2, classId: c7, installmentId: q1 }))!.issued).toBeGreaterThan(0);
    const slab = await m.prisma.transportFareSlab.findUniqueOrThrow({ where: { id: slab2 }, select: { version: true, name: true } });
    await m.updateFareSlab(manager, { id: slab2, version: slab.version, name: slab.name, amount: "1700.00", oneWayAmount: "900.00" });
    const a1 = await liveIn(s2, students[1]);
    await m.endAllocation(manager, { id: a1!.id, version: a1!.version, endOn: `${Y + 1}-06-30`, reason: "Synthetic end" });
    const inv = await m.prisma.feeInvoice.findFirstOrThrow({ where: { studentId: students[0], installmentId: q1, deletedAt: null }, select: { id: true, version: true } });
    await m.cancelInvoice(accountant, { id: inv.id, version: inv.version, reason: "Synthetic cancel" });
    const rec = await m.transportReconciliation(manager, s2);
    expect(rec).toMatchObject({ applicable: true, rows: [] });
    expect(rec.applicable && rec.checked).toBeGreaterThanOrEqual(3);
    expect((await charges(students[0])).map((c) => c.amount.toString())).toEqual(["1700", "1700"]); // Q1 un-invoiced again → current fare
    expect((await charges(students[1])).map((c) => [c.installmentId, c.amount.toString(), c.invoiceItem !== null])).toEqual([[q1, "1600", true]]); // ended: Q1 issued stays, Q2 dropped
    // A charge that vanished (e.g. removed by hand) is a mismatch: missing 1 for that student (Rider 0 is always copied — first in name order).
    const zero = await charges(students[0]);
    const q2charge = zero.find((c) => c.installmentId === q2)!;
    await m.prisma.studentFeeCharge.update({ where: { id: q2charge.id }, data: { deletedAt: new Date() } });
    const bad = await m.transportReconciliation(manager, s2);
    expect(bad.applicable && bad.rows.map((r) => [r.studentId, r.missing, r.extra, r.amountMissing])).toEqual([[students[0], 1, 0, "1700.00"]]);
    await expect(m.resyncStudentTransportCharges(accountant, { studentId: students[0], academicSessionId: s2 })).rejects.toMatchObject({ name: "ForbiddenError" });
    expect(await m.resyncStudentTransportCharges(manager, { studentId: students[0], academicSessionId: s2 })).toMatchObject({ created: 1, removed: 0 });
    expect(await m.transportReconciliation(manager, s2)).toMatchObject({ rows: [] });
    // Review L-4: a student not enrolled in the session (or unknown) is refused, nothing written.
    await expect(m.resyncStudentTransportCharges(manager, { studentId: manualStudent, academicSessionId: s1 })).rejects.toMatchObject({ name: "NotFoundError" });
    await expect(m.resyncStudentTransportCharges(manager, { studentId: "z".repeat(24), academicSessionId: s2 })).rejects.toMatchObject({ name: "NotFoundError" });
  }, 240_000);

  it("review L-2: a re-run never re-copies transport the office ended in the next session", async () => {
    expect(await liveIn(s2, students[1])).toBeNull(); // ended in the simulated term above
    const fullBefore = previewed.rows.filter((r) => r.reason === "ROUTE_FULL").map((r) => r.studentId);
    const again = await m.confirmRollover(manager, rollover);
    expect(again.skippedRows.find((r) => r.studentId === students[1])?.reason).toBe("ALREADY_ALLOCATED");
    // The seat students[1] gave up may go to a student who was skipped as ROUTE_FULL — never back to students[1].
    expect(again.copied).toBeLessThanOrEqual(1);
    const copiedNow = (await m.prisma.studentTransport.findMany({ where: { academicSessionId: s2, status: "LIVE", studentId: { in: students } }, select: { studentId: true } })).map((r) => r.studentId);
    expect(copiedNow).not.toContain(students[1]);
    for (const id of copiedNow) expect([students[0], students[3], ...fullBefore], id).toContain(id);
    expect(await liveIn(s2, students[1])).toBeNull();
  }, 180_000);

  it("leavers: only LEFT enrollments are listed (not promoted / detained); bulk end on the leaving date; others refused", async () => {
    const leavers = await m.listLeaverAllocations(manager, s1);
    expect(leavers.map((l) => l.studentId)).toEqual([students[9]]);
    // Review L-1: readmitted between the list and the click → refused (checked under the lock), nothing ended.
    const key = { studentId_academicSessionId: { studentId: students[9], academicSessionId: s1 } };
    await m.prisma.studentEnrollment.update({ where: key, data: { status: "ACTIVE", leftOn: null } });
    const refused = await m.endLeaverAllocations(manager, { academicSessionId: s1, items: [{ id: leavers[0].id, version: leavers[0].version }] });
    expect(refused).toMatchObject({ ended: 0, failed: [{ id: leavers[0].id, message: "This student is no longer marked as left." }] });
    expect(await liveIn(s1, students[9])).not.toBeNull();
    await m.prisma.studentEnrollment.update({ where: key, data: { status: "LEFT", leftOn: d(`${Y}-09-30`) } });
    const own = await liveIn(s1, students[0]);
    const res = await m.endLeaverAllocations(manager, { academicSessionId: s1, items: [{ id: leavers[0].id, version: leavers[0].version }, { id: own!.id, version: own!.version }] });
    expect(res.ended).toBe(1);
    expect(res.failed.map((f) => f.id)).toEqual([own!.id]);
    const ended = await m.prisma.studentTransport.findUniqueOrThrow({ where: { id: leavers[0].id }, select: { status: true, endOn: true, endedReason: true } });
    expect(ended).toMatchObject({ status: "ENDED", endedReason: "Left the school" });
    expect(ended.endOn!.toISOString().slice(0, 10)).toBe(`${Y}-09-30`);
    expect(await m.listLeaverAllocations(manager, s1)).toEqual([]);
  }, 120_000);

  it("utilization and stop counts match the seats (LIVE + ACTIVE only); CSV is formula-safe and audited without data", async () => {
    const u = await m.transportUtilization(manager, s2);
    const r1 = u.rows.find((r) => r.id === routesS2.R1)!;
    const live = await m.prisma.studentTransport.count({ where: { academicSessionId: s2, routeId: routesS2.R1, status: "LIVE", enrollment: { status: "ACTIVE" } } });
    expect(r1).toMatchObject({ limit: 3, pickup: live, drop: live, utilization: Math.round((live / 3) * 100) });
    expect(r1.free).toEqual({ pickup: 3 - live, drop: 3 - live });
    expect(r1.stops.find((s) => s.id === stopsS2.main)?.riders).toBe(live);
    // A stop name that looks like a formula is exported as text.
    await m.prisma.transportStop.update({ where: { id: stopsS2.market }, data: { name: "=HYPERLINK(1)" } });
    const out = await m.exportTransportReport(manager, { report: "stops", academicSessionId: s2 });
    expect(out.csv).toContain("'=HYPERLINK(1)");
    expect(out.csv).not.toMatch(/,=HYPERLINK/);
    const rec = await m.exportTransportReport(accountant, { report: "reconciliation", academicSessionId: s2 });
    expect(rec.csv.split("\r\n")[0]).toContain("Student ID");
    const a = await m.prisma.auditLog.findFirstOrThrow({ where: { action: "transport_report.export", entityId: "stops" }, orderBy: { at: "desc" }, select: { after: true } });
    expect(a.after).toMatchObject({ report: "stops", filters: { academicSessionId: s2 }, format: "csv" });
    expect(JSON.stringify(a.after)).not.toMatch(/HYPERLINK|Synthetic|Market/);
  }, 120_000);
});
