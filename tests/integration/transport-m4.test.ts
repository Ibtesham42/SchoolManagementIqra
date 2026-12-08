import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { integrationEnabled } from "../test-scope";

/**
 * Phase 7A-M4 against real Postgres (Test branch only, S-05 guard). PHASE_7_PLAN §6 acceptance, scaled down for the
 * free tier (5-seat instead of 40-seat vehicle — the same invariant): parallel allocations stop exactly at the seat
 * limit; per-direction counting; crossing stop changes between two full routes don't deadlock; a smaller vehicle is
 * refused; fees: only un-invoiced installments are charged, ending drops only un-invoiced charges, issued invoices
 * byte-identical before and after (snapshot), re-sync idempotent, fare preview = applied, cancelInvoice then re-sync
 * consistent, removeCharge still refuses TRANSPORT, a failed allocation writes no charge; KI-114 crew re-check; manifest
 * phones only for transport staff / guardian-contact readers. Synthetic data; everything removed in afterAll.
 */
const enabled = integrationEnabled();

const load = async () => ({
  ...(await import("@/lib/db")),
  ...(await import("@/lib/auth/session")),
  ...(await import("@/modules/fees/setup.service")),
  ...(await import("@/modules/fees/concessions.service")),
  ...(await import("@/modules/fees/invoices.service")),
  ...(await import("@/modules/settings/settings.service")),
  ...(await import("@/modules/students/guardian-contacts.tx")),
  ...(await import("@/modules/transport/vehicles.service")),
  ...(await import("@/modules/transport/crew.service")),
  ...(await import("@/modules/transport/fare-slabs.service")),
  ...(await import("@/modules/transport/routes.service")),
  ...(await import("@/modules/transport/allocations.service")),
  ...(await import("@/modules/transport/allocation-sync.tx")),
  ...(await import("@/modules/transport/transport-dashboard.service")),
});
const m = enabled ? await load() : (null as unknown as Awaited<ReturnType<typeof load>>);
const fx = enabled ? await import("./staff-fixture") : null;

describe.skipIf(!enabled)("Transport 7A-M4 routes, allocations and fees (integration)", () => {
  const run = `tr${Date.now().toString(36)}`;
  const tag = Math.random().toString(36).slice(2, 6).toUpperCase().replace(/[^A-Z0-9]/g, "Q");
  const Y = 2100 + Math.floor(Math.random() * 700);
  const d = (s: string) => new Date(`${s}T00:00:00.000Z`);
  type Ctx = NonNullable<Awaited<ReturnType<typeof m.validateSessionToken>>>;
  let manager: Ctx, accountant: Ctx, librarian: Ctx;
  let sessionId: string, closedPrior: string, classId: string, sectionId: string, tui: string, q1: string, q2: string, q3: string;
  const students: string[] = [];
  const vehicles: Record<string, string> = {};
  let slabA: string, slabB: string, r5: string, r2: string, rA: string, rB: string, rF: string;
  const stops: Record<string, string> = {};
  let guardianId = "";
  /** Students (indexes) seated on the 5-seat route by the capacity test — whichever 5 won. */
  const onR5: number[] = [];
  let transportCategoryExisted = true;
  let formatsBefore: { feeReceipt: string | null; feeInvoice: string | null } = { feeReceipt: null, feeInvoice: null };

  async function user(suffix: string, roleKey: string) {
    const role = await m.prisma.role.findUniqueOrThrow({ where: { key: roleKey } });
    return m.prisma.user.create({ data: { username: `${run}-${suffix}`, displayName: `Synthetic ${suffix}`, passwordHash: "x", roles: { create: { roleId: role.id } } } });
  }
  const login = async (id: string) => (await m.validateSessionToken((await m.createSession(id, { long: false })).token))!;
  const charges = (studentId: string) =>
    m.prisma.studentFeeCharge.findMany({ where: { studentId, academicSessionId: sessionId, source: "TRANSPORT", deletedAt: null }, orderBy: { installment: { dueOn: "asc" } }, select: { id: true, installmentId: true, amount: true, invoiceItem: { select: { id: true } } } });
  const snapshot = async () =>
    JSON.stringify(
      await m.prisma.feeInvoice.findMany({
        where: { academicSessionId: sessionId, deletedAt: null },
        orderBy: { id: "asc" },
        select: { id: true, invoiceNo: true, total: true, subtotal: true, status: true, version: true, items: { orderBy: { id: "asc" }, select: { id: true, amount: true, description: true, chargeId: true } } },
      }),
    );
  const stop = (route: string, name: string, fareSlabId: string) => m.createStop(manager, { routeId: route, name, pickupTime: "07:10", dropTime: "14:20", fareSlabId });
  const allocate = (i: number, routeId: string, stopId: string, mode: "BOTH" | "PICKUP" | "DROP" = "BOTH", startOn = `${Y}-04-01`) => m.createAllocation(manager, { studentId: students[i], academicSessionId: sessionId, routeId, stopId, mode, startOn });
  const live = (i: number) => m.prisma.studentTransport.findFirstOrThrow({ where: { studentId: students[i], academicSessionId: sessionId, status: "LIVE" }, select: { id: true, version: true } });

  beforeAll(async () => {
    await (await import("./catalog-setup")).ensureCatalog();
    transportCategoryExisted = (await m.prisma.feeCategory.count({ where: { code: "TRANSPORT" } })) > 0;
    manager = await login((await user("tm", "TRANSPORT_MANAGER")).id);
    accountant = await login((await user("acc", "ACCOUNTANT")).id);
    librarian = await login((await user("lib", "LIBRARIAN")).id);
    formatsBefore = await m.getFeeNumberFormats(accountant);
    await m.updateFeeNumberFormats(await login((await user("fmt", "SCHOOL_ADMIN")).id), { feeReceipt: `R${tag}/{SEQ:5}`, feeInvoice: `I${tag}/{SEQ:5}` });
    sessionId = (await m.prisma.academicSession.create({ data: { name: `${run}-${Y}`, startDate: d(`${Y}-04-01`), endDate: d(`${Y + 1}-03-31`), status: "ACTIVE" } })).id;
    closedPrior = (await m.prisma.academicSession.create({ data: { name: `${run}-${Y - 1}`, startDate: d(`${Y - 1}-04-01`), endDate: d(`${Y}-03-31`), status: "CLOSED" } })).id;
    classId = (await m.prisma.schoolClass.create({ data: { code: `${tag}C6`, name: `${run} six`, nameKey: `${run} six`, numericLevel: 6 } })).id;
    sectionId = (await m.prisma.section.create({ data: { academicSessionId: sessionId, classId, name: "A", nameKey: "a", code: `${tag}C6-A`, capacity: 40 } })).id;
    for (let n = 0; n < 14; n++) {
      const s = await m.prisma.student.create({
        data: { studentCode: `${tag}-TR-${n}`, admissionNo: `${tag}-TA-${n}`, firstName: "Synthetic", fullName: `Synthetic Rider ${n}`, fullNameNormalized: `synthetic rider ${n}`, dob: d("2090-06-01"), gender: "OTHER", admissionDate: d(`${Y}-04-01`), admittedSessionId: closedPrior },
      });
      students.push(s.id);
      await m.prisma.studentEnrollment.create({ data: { studentId: s.id, academicSessionId: sessionId, sectionId, enrolledOn: d(`${Y}-04-01`) } });
    }
    guardianId = (await m.prisma.guardian.create({ data: { name: `Synthetic Guardian ${run}`, phone: "9567800002" } })).id;
    await m.prisma.studentGuardian.create({ data: { studentId: students[6], guardianId, relation: "FATHER", isPrimary: true } });
    tui = (await m.createFeeCategory(accountant, { code: `${tag}TUI`, name: `${run} Tuition`, kind: "REGULAR", appliesTo: "ALL" }))!.id;
    q1 = (await m.createFeeInstallment(accountant, { academicSessionId: sessionId, name: "Q1", dueOn: `${Y}-04-10`, sortOrder: 0 }))!.id;
    q2 = (await m.createFeeInstallment(accountant, { academicSessionId: sessionId, name: "Q2", dueOn: `${Y}-10-10`, sortOrder: 1 }))!.id;
    q3 = (await m.createFeeInstallment(accountant, { academicSessionId: sessionId, name: "Q3", dueOn: `${Y + 1}-01-10`, sortOrder: 2 }))!.id;
    await m.createFeeStructure(accountant, {
      academicSessionId: sessionId,
      classId,
      name: "Six",
      items: [q1, q2, q3].map((installmentId) => ({ categoryId: tui, installmentId, amount: "1000.00" })),
    });
    for (const [k, seats] of [["v5", 5], ["v5b", 5], ["v2", 2], ["va", 1], ["vb", 1], ["vs", 1]] as const) {
      vehicles[k] = (await m.createVehicle(manager, { registrationNo: `ZX${tag}${String(seats)}${k.length}${Object.keys(vehicles).length}`, label: `Bus ${k} ${run}`, kind: "VAN", seatingCapacity: seats, ownership: "OWNED", contractorName: null })).id;
    }
    slabA = (await m.createFareSlab(manager, { academicSessionId: sessionId, name: `Zone A ${run}`, amount: "1500.00", oneWayAmount: "900.00" })).id;
    slabB = (await m.createFareSlab(manager, { academicSessionId: sessionId, name: `Zone B ${run}`, amount: "2000.00", oneWayAmount: null })).id;
    const route = async (code: string, vehicleId: string) => (await m.createRoute(manager, { academicSessionId: sessionId, code: `${tag}${code}`, name: `Route ${code}`, vehicleId, driverCrewId: null, attendantCrewId: null, seatCap: null })).id;
    r5 = await route("R5", vehicles.v5);
    r2 = await route("R2", vehicles.v2);
    rA = await route("RA", vehicles.va);
    rB = await route("RB", vehicles.vb);
    rF = await route("RF", vehicles.v5b);
    for (const [k, r, slab] of [["r5", r5, slabA], ["r2", r2, slabA], ["rA", rA, slabA], ["rB", rB, slabA], ["rFa", rF, slabA], ["rFb", rF, slabB]] as const) stops[k] = (await stop(r, `Stop ${k}`, slab)).id;
  }, 300_000);

  afterAll(async () => {
    const { prisma } = m;
    if (!prisma) return;
    await prisma.feeInvoiceItem.deleteMany({ where: { invoice: { academicSessionId: sessionId } } });
    await prisma.feeInvoice.deleteMany({ where: { academicSessionId: sessionId } });
    await prisma.studentFeeCharge.deleteMany({ where: { academicSessionId: sessionId } });
    await prisma.studentTransport.deleteMany({ where: { academicSessionId: sessionId } });
    await prisma.transportStop.deleteMany({ where: { academicSessionId: sessionId } });
    await prisma.transportRoute.deleteMany({ where: { academicSessionId: sessionId } });
    await prisma.transportFareSlab.deleteMany({ where: { academicSessionId: sessionId } });
    await prisma.transportCrew.deleteMany({ where: { OR: [{ externalName: { contains: run } }, { employee: { employeeCode: { startsWith: `FIX-FX${tag}` } } }] } });
    await prisma.transportVehicle.deleteMany({ where: { id: { in: Object.values(vehicles) } } });
    await prisma.feeStructure.deleteMany({ where: { academicSessionId: sessionId } });
    await prisma.feeInstallment.deleteMany({ where: { academicSessionId: sessionId } });
    await prisma.feeCategory.deleteMany({ where: { code: { startsWith: tag } } });
    // The TRANSPORT system head: removed only if this suite created it and nothing else uses it.
    if (!transportCategoryExisted && (await prisma.studentFeeCharge.count({ where: { category: { code: "TRANSPORT" } } })) === 0 && (await prisma.feeInvoiceItem.count({ where: { category: { code: "TRANSPORT" } } })) === 0) {
      await prisma.feeCategory.deleteMany({ where: { code: "TRANSPORT" } });
    }
    await prisma.studentGuardian.deleteMany({ where: { guardianId } });
    await prisma.guardian.deleteMany({ where: { id: guardianId } });
    await prisma.studentEnrollment.deleteMany({ where: { academicSessionId: sessionId } });
    await prisma.student.deleteMany({ where: { id: { in: students } } });
    await prisma.section.deleteMany({ where: { academicSessionId: sessionId } });
    await prisma.schoolClass.deleteMany({ where: { id: classId } });
    await prisma.academicSession.deleteMany({ where: { id: { in: [sessionId, closedPrior].filter(Boolean) } } });
    const s = await prisma.schoolSetting.findUnique({ where: { id: "default" }, select: { idFormats: true } });
    if (s) {
      const f = { ...((s.idFormats ?? {}) as Record<string, unknown>) };
      for (const k of ["feeReceipt", "feeInvoice"] as const) {
        if (formatsBefore[k]) f[k] = formatsBefore[k];
        else delete f[k];
      }
      await prisma.schoolSetting.update({ where: { id: "default" }, data: { idFormats: f as object } });
    }
    if (fx) await fx.removeStaffFixtures(prisma, tag);
    await prisma.user.deleteMany({ where: { username: { startsWith: run } } });
    await prisma.$disconnect();
  }, 300_000);

  it("RBAC: readers can't write slabs, routes or allocations; non-holders can't read", async () => {
    await expect(m.createFareSlab(accountant, { academicSessionId: sessionId, name: "X", amount: "1.00", oneWayAmount: null })).rejects.toMatchObject({ name: "ForbiddenError" });
    await expect(m.createRoute(accountant, { academicSessionId: sessionId, code: "X1", name: "X", vehicleId: null, driverCrewId: null, attendantCrewId: null, seatCap: null })).rejects.toMatchObject({ name: "ForbiddenError" });
    await expect(m.createAllocation(accountant, { studentId: students[13], academicSessionId: sessionId, routeId: r5, stopId: stops.r5, mode: "BOTH", startOn: `${Y}-04-01` })).rejects.toMatchObject({ name: "ForbiddenError" });
    await expect(m.listRoutes(librarian, sessionId)).rejects.toMatchObject({ name: "ForbiddenError" });
    await expect(m.routeManifest(librarian, r5)).rejects.toMatchObject({ name: "ForbiddenError" });
    expect((await m.listRoutes(accountant, sessionId)).length).toBe(5);
  });

  it("KI-114: a staff crew member who resigned can't be assigned to a route; the crew list and dashboard flag them", async () => {
    const u = await user("crew", "LIBRARIAN");
    const employeeId = await fx!.linkTeachingEmployee(m.prisma, tag, u.id, { staffType: "NON_TEACHING" });
    const crew = await m.createCrew(manager, { role: "ATTENDANT", kind: "EMPLOYEE", employeeId, externalName: null, externalPhone: null, agency: null, licenceNo: null, licenceExpiresOn: null });
    await m.prisma.employee.update({ where: { id: employeeId }, data: { employmentStatus: "RESIGNED", leavingDate: d("2026-01-01"), leavingReason: "Fixture" } });
    const route = await m.prisma.transportRoute.findUniqueOrThrow({ where: { id: rF }, select: { version: true, code: true, name: true } });
    await expect(m.updateRoute(manager, { id: rF, version: route.version, code: route.code, name: route.name, vehicleId: vehicles.v5b, driverCrewId: null, attendantCrewId: crew.id, seatCap: null })).rejects.toMatchObject({ name: "ValidationError", details: [expect.objectContaining({ path: "attendantCrewId" })] });
    expect((await m.listCrew(manager)).find((c) => c.id === crew.id)?.staffIneligible).toBe(true);
    expect((await m.getTransportDashboard(manager)).ineligibleCrew.map((c) => c.id)).toContain(crew.id);
    // An external attendant is fine.
    const ext = await m.createCrew(manager, { role: "ATTENDANT", kind: "EXTERNAL", employeeId: "", externalName: `Synthetic Attendant ${run}`, externalPhone: null, agency: null, licenceNo: null, licenceExpiresOn: null });
    await m.updateRoute(manager, { id: rF, version: route.version, code: route.code, name: route.name, vehicleId: vehicles.v5b, driverCrewId: null, attendantCrewId: ext.id, seatCap: null });
  });

  it("capacity: 6 parallel allocations to a 5-seat route → never more than 5; the rest a clear refusal", async () => {
    // Every write waits at most 5 s for the route lock (KI-044): under a burst some requests get "busy, try again"
    // instead of waiting. The invariant: never more than the seats, and every refusal is a seat conflict or busy.
    const out = await Promise.allSettled([0, 1, 2, 3, 4, 5].map((i) => allocate(i, r5, stops.r5)));
    const ok = out.filter((o) => o.status === "fulfilled").length;
    expect(ok).toBeLessThanOrEqual(5);
    for (const o of out) if (o.status === "rejected") expect(["ConflictError", "ServiceBusyError"]).toContain((o.reason as Error).name);
    // The office retries the busy ones: exactly 5 seats end up taken, and the sixth student gets "route full".
    let conflicts = 0;
    for (const [i, o] of out.entries()) {
      if (o.status === "fulfilled") {
        onR5.push(i);
        continue;
      }
      try {
        await allocate(i, r5, stops.r5);
        onR5.push(i);
      } catch (e) {
        expect(e).toMatchObject({ name: "ConflictError", message: expect.stringMatching(/full/) });
        conflicts += 1;
      }
    }
    expect(conflicts).toBe(1);
    expect((await m.listRoutes(manager, sessionId)).find((r) => r.id === r5)?.taken).toEqual({ PICKUP: 5, DROP: 5 });
  }, 120_000);

  it("seats are counted per direction", async () => {
    await allocate(7, r2, stops.r2, "BOTH");
    await allocate(8, r2, stops.r2, "PICKUP");
    await allocate(9, r2, stops.r2, "DROP");
    await expect(allocate(10, r2, stops.r2, "PICKUP")).rejects.toMatchObject({ name: "ConflictError", message: expect.stringMatching(/pick-up/) });
    await expect(allocate(10, r2, stops.r2, "BOTH")).rejects.toMatchObject({ name: "ConflictError" });
  });

  it("a smaller vehicle than the students allocated is refused", async () => {
    const r = await m.prisma.transportRoute.findUniqueOrThrow({ where: { id: r2 }, select: { version: true, code: true, name: true } });
    await expect(m.updateRoute(manager, { id: r2, version: r.version, code: r.code, name: r.name, vehicleId: vehicles.vs, driverCrewId: null, attendantCrewId: null, seatCap: null })).rejects.toMatchObject({ name: "ConflictError" });
    await expect(m.updateRoute(manager, { id: r2, version: r.version, code: r.code, name: r.name, vehicleId: vehicles.v2, driverCrewId: null, attendantCrewId: null, seatCap: 1 })).rejects.toMatchObject({ name: "ConflictError" });
  });

  it("crossing changes between two full routes, both orders in parallel: no deadlock, both refused", async () => {
    await allocate(11, rA, stops.rA);
    await allocate(12, rB, stops.rB);
    const [a, b] = [await live(11), await live(12)];
    const t0 = Date.now();
    const out = await Promise.allSettled([
      m.changeAllocation(manager, { id: a.id, version: a.version, routeId: rB, stopId: stops.rB, mode: "BOTH", changeOn: `${Y}-05-01` }),
      m.changeAllocation(manager, { id: b.id, version: b.version, routeId: rA, stopId: stops.rA, mode: "BOTH", changeOn: `${Y}-05-01` }),
    ]);
    expect(Date.now() - t0).toBeLessThan(30_000);
    expect(out.map((o) => (o.status === "rejected" ? (o.reason as Error).name : "ok"))).toEqual(["ConflictError", "ConflictError"]);
  }, 60_000);

  it("fees: charges on every un-invoiced installment in the window; ending drops only un-invoiced ones; issued invoices byte-identical", async () => {
    const s0 = students[onR5[0]];
    expect((await charges(s0)).map((c) => [c.installmentId, c.amount.toString()])).toEqual([
      [q1, "1500"],
      [q2, "1500"],
      [q3, "1500"],
    ]);
    // Issue Q1 for the class: the TRANSPORT charge is billed on the invoice.
    expect((await m.issueInvoices(accountant, { academicSessionId: sessionId, classId, installmentId: q1 }))!.issued).toBeGreaterThan(0);
    const inv = await m.prisma.feeInvoice.findFirstOrThrow({ where: { studentId: s0, installmentId: q1, deletedAt: null }, select: { total: true, items: { select: { description: true, amount: true } } } });
    expect(inv.total.toString()).toBe("2500"); // 1000 tuition + 1500 transport
    expect(inv.items.map((i) => i.description)).toContain("Transport fee");
    const before = await snapshot();
    const a = await live(onR5[0]);
    const ended = await m.endAllocation(manager, { id: a.id, version: a.version, endOn: `${Y}-09-30`, reason: "Family moved" });
    expect(ended.charges).toMatchObject({ created: 0, removed: 2 });
    const after = await charges(s0);
    expect(after).toHaveLength(1);
    expect(after[0]).toMatchObject({ installmentId: q1, invoiceItem: { id: expect.any(String) } });
    expect(await snapshot()).toBe(before);
    // A new allocation can't re-bill the invoiced Q1 either.
    await m.createAllocation(manager, { studentId: s0, academicSessionId: sessionId, routeId: rF, stopId: stops.rFb, mode: "BOTH", startOn: `${Y}-10-01` });
    expect((await charges(s0)).map((c) => [c.installmentId, c.amount.toString(), c.invoiceItem !== null])).toEqual([
      [q1, "1500", true],
      [q2, "2000", false],
      [q3, "2000", false],
    ]);
    expect(await snapshot()).toBe(before);
  });

  it("fees: re-sync is idempotent; fare preview = applied; issued invoices unchanged; removeCharge refuses TRANSPORT", async () => {
    const actor = { userId: null, label: "system:test" };
    const again = await m.prisma.$transaction((tx) => m.resyncStudentChargesTx(tx, actor, students[onR5[1]], sessionId));
    expect(again).toMatchObject({ created: 0, removed: 0 });
    const before = await snapshot();
    const slab = await m.prisma.transportFareSlab.findUniqueOrThrow({ where: { id: slabA }, select: { version: true, name: true } });
    const input = { id: slabA, version: slab.version, name: slab.name, amount: "1800.00", oneWayAmount: "900.00" };
    const preview = await m.previewFareSlabChange(manager, input);
    expect(await m.prisma.studentFeeCharge.count({ where: { academicSessionId: sessionId, source: "TRANSPORT", deletedAt: null, amount: 1800 } })).toBe(0); // preview wrote nothing
    const applied = await m.updateFareSlab(manager, input);
    expect(applied).toEqual(preview);
    expect(applied.chargesCreated).toBeGreaterThan(0);
    expect((await charges(students[onR5[1]])).map((c) => c.amount.toString())).toEqual(["1500", "1800", "1800"]); // Q1 invoiced stays
    expect(await snapshot()).toBe(before);
    const tr = (await charges(students[onR5[1]]))[1];
    const row = await m.prisma.studentFeeCharge.findUniqueOrThrow({ where: { id: tr.id }, select: { version: true } });
    await expect(m.removeCharge(accountant, { id: tr.id, version: row.version })).rejects.toMatchObject({ name: "ConflictError" });
  });

  it("fees: cancelInvoice rebuilds the transport charge at the CURRENT fare in the same transaction (review M-1); re-sync is then a no-op", async () => {
    const s1 = students[onR5[1]];
    const inv = await m.prisma.feeInvoice.findFirstOrThrow({ where: { studentId: s1, installmentId: q1, deletedAt: null }, select: { id: true, version: true } });
    await m.cancelInvoice(accountant, { id: inv.id, version: inv.version, reason: "Synthetic cancel for the transport test" });
    // No re-sync call in between: a re-issue now would bill exactly this line — never the stale amount of the cancelled invoice.
    const q1Charges = (await charges(s1)).filter((c) => c.installmentId === q1);
    expect(q1Charges).toHaveLength(1);
    expect(q1Charges[0]).toMatchObject({ invoiceItem: null });
    expect(q1Charges[0].amount.toString()).toBe("1800"); // un-invoiced now → the current fare (O5), not the issued one
    const actor = { userId: null, label: "system:test" };
    expect(await m.prisma.$transaction((tx) => m.resyncStudentChargesTx(tx, actor, s1, sessionId))).toMatchObject({ created: 0, removed: 0 });
  });

  it("a failed allocation writes no charge; a same-day change bills each installment once", async () => {
    const count = () => m.prisma.studentFeeCharge.count({ where: { academicSessionId: sessionId, source: "TRANSPORT", deletedAt: null } });
    const n = await count();
    await expect(allocate(13, rA, stops.rA)).rejects.toMatchObject({ name: "ConflictError" }); // 1 seat, taken
    expect(await count()).toBe(n);
    await allocate(6, rF, stops.rFa, "BOTH", `${Y}-04-01`);
    const a = await live(6);
    await m.changeAllocation(manager, { id: a.id, version: a.version, routeId: rF, stopId: stops.rFb, mode: "BOTH", changeOn: `${Y}-04-01` });
    const c = await charges(students[6]);
    // Q1's invoice was issued for the whole class earlier (tuition only), so Q1 is never charged; Q2 / Q3 once each,
    // at the new stop's fare — the old window (same start day) bills nothing.
    expect(c.map((x) => [x.installmentId, x.amount.toString()])).toEqual([
      [q2, "2000"],
      [q3, "2000"],
    ]);
  });

  it("manifest: guardian phone only for transport staff or guardian-contact readers; no DOB; leavers listed and free their seat", async () => {
    const forManager = await m.routeManifest(manager, rF);
    expect(forManager.showPhones).toBe(true);
    const rider = forManager.stops.flatMap((s) => s.riders).find((r) => r.studentId === students[6]);
    expect(rider).toMatchObject({ guardianPhone: "9567800002", fullName: "Synthetic Rider 6" });
    expect(JSON.stringify(forManager)).not.toMatch(/dob|2090-06-01|address/i);
    const forAccountant = await m.routeManifest(accountant, rF);
    expect(forAccountant.showPhones).toBe(m.canReadGuardianContacts(accountant));
    if (!forAccountant.showPhones) expect(JSON.stringify(forAccountant)).not.toContain("9567800002");
    // A leaver keeps a LIVE allocation until ended, but no longer holds a seat.
    const takenBefore = (await m.listRoutes(manager, sessionId)).find((r) => r.id === r5)!.taken.PICKUP;
    await m.prisma.studentEnrollment.update({ where: { studentId_academicSessionId: { studentId: students[onR5[2]], academicSessionId: sessionId } }, data: { status: "LEFT", leftOn: d(`${Y}-06-30`) } });
    expect((await m.listLeaverAllocations(manager, sessionId)).map((l) => l.studentId)).toContain(students[onR5[2]]);
    expect((await m.listRoutes(manager, sessionId)).find((r) => r.id === r5)?.taken).toEqual({ PICKUP: takenBefore - 1, DROP: takenBefore - 1 });
    expect((await m.routeManifest(manager, r5)).total).toBe(takenBefore - 1);
  });
  it("review L-3: a fare change racing an allocation for the same student ends at the NEW fare (both orders)", async () => {
    // Student 10 was never allocated. rF has seats; stop rFb uses slab B (2000). Q1 is invoiced class-wide (never charged).
    const slab = await m.prisma.transportFareSlab.findUniqueOrThrow({ where: { id: slabB }, select: { version: true, name: true } });
    const out = await Promise.allSettled([
      allocate(10, rF, stops.rFb, "BOTH"),
      m.updateFareSlab(manager, { id: slabB, version: slab.version, name: slab.name, amount: "2400.00", oneWayAmount: null }),
    ]);
    expect(out.map((o) => (o.status === "rejected" ? (o.reason as Error).name : "ok"))).toEqual(["ok", "ok"]);
    expect((await charges(students[10])).map((x) => [x.installmentId, x.amount.toString()])).toEqual([
      [q2, "2400"],
      [q3, "2400"],
    ]);
    const actor = { userId: null, label: "system:test" };
    expect(await m.prisma.$transaction((tx) => m.resyncStudentChargesTx(tx, actor, students[10], sessionId))).toMatchObject({ created: 0, removed: 0 });
  }, 60_000);
});
