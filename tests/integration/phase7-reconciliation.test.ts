import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { integrationEnabled } from "../test-scope";
import { discoverIds, protectedCleanup } from "./run-cleanup";
import { ledgerClosureSteps } from "./run-closure";
import { prismaRunner, RunLedger } from "./run-ledger";

/**
 * Phase 7 closure criterion 5 (PHASE_7_PLAN §13): the transport-charge and library-fines reconciliation reports are
 * clean after a simulated term on Neon Test (S-05 guard). One synthetic "now" session, four students:
 * - transport: students 0 and 1 allocated → TRANSPORT charges on Q1 and Q2;
 * - library: students 2 and 3 return books late → OVERDUE fines, posted to fees (CHARGED, LIBRARY charge on Q1);
 * - Q1 invoices issued (tuition + transport + library); student 0 pays part; student 3's Q1 invoice is cancelled
 *   (the fine's charge goes back to the un-invoiced Q1, never lost or doubled) and Q1 is issued again for them.
 * Then `transportReconciliation` has no rows and the three library checks of `runReconciliation` have no samples from
 * this run; a charge removed by hand is caught and putting it back clears it. The school's current session, library
 * rules and fee number formats are switched for this suite and put back in afterAll. Synthetic data only.
 */
const enabled = integrationEnabled();

const load = async () => ({
  ...(await import("@/lib/db")),
  ...(await import("@/lib/auth/session")),
  ...(await import("@/lib/format")),
  ...(await import("@/modules/fees/setup.service")),
  ...(await import("@/modules/fees/invoices.service")),
  ...(await import("@/modules/fees/collection.service")),
  ...(await import("@/modules/fees/reconciliation.service")),
  ...(await import("@/modules/settings/settings.service")),
  ...(await import("@/modules/library/catalogue.service")),
  ...(await import("@/modules/library/desk.service")),
  ...(await import("@/modules/library/library-rules")),
  ...(await import("@/modules/transport/vehicles.service")),
  ...(await import("@/modules/transport/fare-slabs.service")),
  ...(await import("@/modules/transport/routes.service")),
  ...(await import("@/modules/transport/allocations.service")),
  ...(await import("@/modules/transport/transport-reports.service")),
});
const m = enabled ? await load() : (null as unknown as Awaited<ReturnType<typeof load>>);

describe.skipIf(!enabled)("Phase 7 simulated term: transport + library fines reconcile (integration)", () => {
  const run = `rc${Date.now().toString(36)}`;
  /** Exact ids this run created (owner rule 2026-12-16): afterAll deletes only these and rows found through them. */
  let ledger: RunLedger | undefined;
  /** Records a row this run created and returns it. */
  const own = <T extends { id: string } | null | undefined>(table: string, row: T): T => {
    ledger!.record(table, row?.id);
    return row;
  };
  const tag = Math.random().toString(36).slice(2, 6).toUpperCase().replace(/[^A-Z0-9]/g, "Q");
  const iso = (x: Date) => x.toISOString().slice(0, 10);
  const d = (s: string) => new Date(`${s}T00:00:00.000Z`);
  type Ctx = NonNullable<Awaited<ReturnType<typeof m.validateSessionToken>>>;
  let accountant: Ctx, principal: Ctx, manager: Ctx, librarian: Ctx;
  let sessionId: string, classId: string, q1: string, q2: string, categoryId: string, bookId: string, vehicleId: string;
  const students: string[] = [];
  let today = "";
  let start = "";
  let settingBefore: { currentAcademicSessionId: string | null; library: unknown } | null = null; // null = never read
  let formatsBefore: { feeReceipt: string | null; feeInvoice: string | null } | null = null; // null = never read
  let existed = { LIBRARY: true, TRANSPORT: true };
  const accessions: string[] = [];

  async function user(suffix: string, roleKey: string) {
    const role = await m.prisma.role.findUniqueOrThrow({ where: { key: roleKey } });
    return own("user", await m.prisma.user.create({ data: { username: `${run}-${suffix}`, displayName: `Synthetic ${suffix}`, passwordHash: "x", roles: { create: { roleId: role.id } } } }));
  }
  const login = async (id: string) => (await m.validateSessionToken((await m.createSession(id, { long: false })).token))!;
  const S = (i: number) => ({ kind: "STUDENT" as const, borrowerId: students[i] });
  const mine = (samples: string[]) => samples.filter((s) => accessions.some((a) => s.startsWith(`${a} `)) || s.includes(`I${tag}/`));
  const libraryChecks = ["library-charges", "library-fines-charged", "library-invoice-lines"] as const;
  const byKey = (r: Awaited<ReturnType<typeof m.runReconciliation>>, k: string) => r.checks.find((c) => c.key === k)!;
  const liveLibraryCharge = (studentId: string) =>
    m.prisma.studentFeeCharge.findFirst({ where: { source: "LIBRARY", studentId, deletedAt: null }, select: { id: true, amount: true, installmentId: true, invoiceItem: { select: { id: true } } } });

  beforeAll(async () => {
    await (await import("./catalog-setup")).ensureCatalog();
    ledger = await RunLedger.begin(prismaRunner(m.prisma), run, "phase7-reconciliation");
    existed = {
      LIBRARY: (await m.prisma.feeCategory.count({ where: { code: "LIBRARY" } })) > 0,
      TRANSPORT: (await m.prisma.feeCategory.count({ where: { code: "TRANSPORT" } })) > 0,
    };
    const s = await m.prisma.schoolSetting.findUniqueOrThrow({ where: { id: "default" }, select: { currentAcademicSessionId: true, features: true, timezone: true } });
    settingBefore = { currentAcademicSessionId: s.currentAcademicSessionId, library: (s.features as Record<string, unknown> | null)?.library };
    today = m.todayInTimeZone(s.timezone);
    accountant = await login((await user("acc", "ACCOUNTANT")).id);
    principal = await login((await user("pri", "PRINCIPAL")).id);
    manager = await login((await user("tm", "TRANSPORT_MANAGER")).id);
    librarian = await login((await user("lib", "LIBRARIAN")).id);
    formatsBefore = await m.getFeeNumberFormats(accountant);
    await m.updateFeeNumberFormats(await login((await user("fmt", "SCHOOL_ADMIN")).id), { feeReceipt: `R${tag}/{SEQ:5}`, feeInvoice: `I${tag}/{SEQ:5}` });

    start = iso(new Date(d(today).getTime() - 90 * 86_400_000));
    const end = iso(new Date(d(today).getTime() + 200 * 86_400_000));
    sessionId = (own("academic_session", await m.prisma.academicSession.create({ data: { name: `${run}-now`, startDate: d(start), endDate: d(end), status: "ACTIVE" } }))).id;
    classId = (own("school_class", await m.prisma.schoolClass.create({ data: { code: `${tag}R5`, name: `${run} five`, nameKey: `${run} five`, numericLevel: 5 } }))).id;
    const sectionId = (await m.prisma.section.create({ data: { academicSessionId: sessionId, classId, name: "A", nameKey: "a", code: `${tag}R5-A`, capacity: 40 } })).id;
    for (let n = 0; n < 4; n++) {
      const st = await m.prisma.student.create({
        data: { studentCode: `${tag}-RC-${n}`, admissionNo: `${tag}-RA-${n}`, firstName: "Synthetic", fullName: `Synthetic Term ${n}`, fullNameNormalized: `synthetic term ${n}`, dob: d("2090-06-01"), gender: "OTHER", admissionDate: d(start), admittedSessionId: sessionId },
      });
      students.push(st.id);
      await m.prisma.studentEnrollment.create({ data: { studentId: st.id, academicSessionId: sessionId, sectionId, enrolledOn: d(start) } });
    }
    const tui = (own("fee_category", await m.createFeeCategory(accountant, { code: `${tag}TUI`, name: `${run} Tuition`, kind: "REGULAR", appliesTo: "ALL" })))!.id;
    q1 = (await m.createFeeInstallment(accountant, { academicSessionId: sessionId, name: "Q1", dueOn: iso(new Date(d(today).getTime() + 10 * 86_400_000)), sortOrder: 0 }))!.id;
    q2 = (await m.createFeeInstallment(accountant, { academicSessionId: sessionId, name: "Q2", dueOn: iso(new Date(d(today).getTime() + 100 * 86_400_000)), sortOrder: 1 }))!.id;
    await m.createFeeStructure(accountant, { academicSessionId: sessionId, classId, name: "Five", items: [q1, q2].map((installmentId) => ({ categoryId: tui, installmentId, amount: "2000.00" })) });

    vehicleId = (own("transport_vehicle", await m.createVehicle(manager, { registrationNo: `ZR${tag}1`, label: `Bus ${run}`, kind: "VAN", seatingCapacity: 10, ownership: "OWNED", contractorName: null }))).id;
    const slab = (own("transport_fare_slab", await m.createFareSlab(manager, { academicSessionId: sessionId, name: `Zone ${run}`, amount: "800.00", oneWayAmount: "500.00" }))).id;
    const routeId = (await m.createRoute(manager, { academicSessionId: sessionId, code: `${tag}T1`, name: `Route ${run}`, vehicleId, driverCrewId: null, attendantCrewId: null, seatCap: null })).id;
    const stopId = (await m.createStop(manager, { routeId, name: "Main Gate", pickupTime: "07:10", dropTime: "14:20", fareSlabId: slab })).id;
    for (const i of [0, 1]) await m.createAllocation(manager, { studentId: students[i], academicSessionId: sessionId, routeId, stopId, mode: "BOTH", startOn: start });

    categoryId = (own("library_category", await m.createCategory(librarian, { name: `Term ${run}` }))).id;
    bookId = (own("library_book", await m.createBook(librarian, { title: `Term Book ${run}`, authors: "Synthetic Author", publisher: null, edition: null, publishedYear: null, isbn: null, language: null, callNo: null, categoryId }))).id;
    accessions.push(`${tag}-T1`, `${tag}-T2`);
    await m.addCopies(librarian, { bookId, accession: "MANUAL", numbers: accessions, acquiredOn: null, source: "PURCHASE", price: null, count: undefined, accessionNos: undefined } as Parameters<typeof m.addCopies>[1]);
    // The desk lends in the school's CURRENT session: point it at this suite's session (restored in afterAll).
    await m.prisma.schoolSetting.update({ where: { id: "default" }, data: { currentAcademicSessionId: sessionId } });
    await m.updateLibrarySettings(librarian, { loanRules: { STUDENT: { maxOpen: 2, loanDays: 14, renewals: 1 }, EMPLOYEE: null }, fines: { perDay: "3.00", graceDays: 0, cap: null, staffFines: false } });
  }, 300_000);

  afterAll(async () => {
    const { prisma } = m;
    if (!prisma) return;
    try {
      // Restore only what beforeAll actually read: a setup that failed earlier must not write defaults over real settings (KI-118 follow-up).
      const s = await prisma.schoolSetting.findUnique({ where: { id: "default" }, select: { features: true, idFormats: true } });
      if (settingBefore) {
        const features = { ...((s?.features ?? {}) as Record<string, unknown>) };
        if (settingBefore.library === undefined) delete features.library;
        else features.library = settingBefore.library;
        await prisma.schoolSetting.update({ where: { id: "default" }, data: { currentAcademicSessionId: settingBefore.currentAcademicSessionId, features: features as object } });
      }
      if (formatsBefore) {
        const f = { ...((s?.idFormats ?? {}) as Record<string, unknown>) };
        for (const k of ["feeReceipt", "feeInvoice"] as const) {
          if (formatsBefore[k]) f[k] = formatsBefore[k];
          else delete f[k];
        }
        await prisma.schoolSetting.update({ where: { id: "default" }, data: { idFormats: f as object } });
      }
      if (!ledger) return; // beforeAll failed before anything was created
      const db = prismaRunner(prisma);
      // The LIBRARY / TRANSPORT system heads: removed only if this run created them (absent when beforeAll looked, created
      // after the run started — by exact code); rows that use them are this run's and are planned with them.
      const created = (["LIBRARY", "TRANSPORT"] as const).filter((code) => !existed[code]);
      if (created.length) ledger.record("fee_category", ...(await discoverIds(db, ledger, "fee_category", [{ column: "code", in: created }])));
      // Exact ids only: the ledger's rows and the rows that hang off them (receipts and allocations with the trigger off,
      // library charges with the maintenance switch — both inside one transaction —, fines, loans, transport, fee rows, …).
      await protectedCleanup(db, ledger, (await ledgerClosureSteps(db, ledger)).steps);
    } finally {
      await prisma.$disconnect();
    }
  }, 300_000);

  it("after a simulated term both reports are clean; a charge removed by hand is caught and putting it back clears it", async () => {
    // Library: two late returns → OVERDUE fines, posted to the next un-invoiced installment (Q1).
    for (const [i, acc, late] of [[2, accessions[0], 5], [3, accessions[1], 8]] as const) {
      await m.issueCopies(librarian, { ...S(i), accessionNos: [acc] });
      const due = m.addDays(today, -late);
      await m.prisma.libraryLoan.updateMany({ where: { copy: { accessionNo: acc }, returnedOn: null }, data: { issuedOn: d(m.addDays(due, -14)), dueOn: d(due) } });
      const r = await m.returnCopy(librarian, { accessionNo: acc, condition: "OK", charge: null });
      expect(r.fines, acc).toEqual([{ kind: "OVERDUE", amount: (late * 3).toFixed(2), status: "CHARGED" }]);
    }
    expect((await liveLibraryCharge(students[2]))?.installmentId).toBe(q1);

    // Fees: Q1 issued for the class (tuition + transport + library); student 0 pays part of it.
    expect((await m.issueInvoices(accountant, { academicSessionId: sessionId, classId, installmentId: q1 }))!.issued).toBe(4);
    const inv0 = await m.prisma.feeInvoice.findFirstOrThrow({ where: { studentId: students[0], installmentId: q1, deletedAt: null }, select: { total: true, items: { select: { kind: true, amount: true } } } });
    expect(inv0.total.toString()).toBe("2800"); // 2000 tuition + 800 transport
    await m.collectPayment(accountant, { studentId: students[0], amount: "1000.00", method: "CASH", transactionRef: null, bankName: null, instrumentDate: null, paidOn: today, invoiceIds: [], waiveLateFeeInvoiceIds: [], waiveReason: null, idempotencyKey: crypto.randomUUID() });
    const inv2 = await m.prisma.feeInvoice.findFirstOrThrow({ where: { studentId: students[2], installmentId: q1, deletedAt: null }, select: { total: true } });
    expect(inv2.total.toString()).toBe("2015"); // 2000 tuition + 15 late fine

    // Student 3's Q1 invoice is cancelled: the fine's charge goes back to the un-invoiced Q1 (never lost, never doubled) and Q1 is issued again.
    const inv3 = await m.prisma.feeInvoice.findFirstOrThrow({ where: { studentId: students[3], installmentId: q1, deletedAt: null }, select: { id: true, version: true } });
    await m.cancelInvoice(accountant, { id: inv3.id, version: inv3.version, reason: "Synthetic cancel" });
    const back = await liveLibraryCharge(students[3]);
    expect(back).toMatchObject({ installmentId: q1, invoiceItem: null });
    expect(back!.amount.toString()).toBe("24");
    expect(await m.prisma.studentFeeCharge.count({ where: { source: "LIBRARY", studentId: students[3] } })).toBe(2); // the cancelled one is history
    expect((await m.issueInvoices(accountant, { academicSessionId: sessionId, classId, installmentId: q1 }))!.issued).toBe(1);

    // Both reports are clean for this run.
    expect(await m.transportReconciliation(manager, sessionId)).toMatchObject({ applicable: true, rows: [] });
    const r = await m.runReconciliation(principal);
    for (const k of [...libraryChecks, "payment-allocations", "item-paid", "invoice-paid", "invoice-totals"]) expect(mine(byKey(r, k).samples), k).toEqual([]);
    expect(mine(byKey(r, "invoice-gaps").samples)).toEqual([]);

    // A library charge removed by hand (soft delete outside the app) leaves a CHARGED fine with nothing on the fees side.
    const live = (await liveLibraryCharge(students[2]))!;
    expect(live.invoiceItem).not.toBeNull();
    await m.prisma.studentFeeCharge.update({ where: { id: live.id }, data: { deletedAt: new Date() } });
    try {
      const bad = await m.runReconciliation(principal);
      const caught = mine(byKey(bad, "library-fines-charged").samples);
      expect(caught).toHaveLength(1);
      expect(caught[0]).toMatch(new RegExp("^" + accessions[0] + " \\d{4}-\\d{2}-\\d{2}$")); // accession + fine date (UTC), no names
      expect(byKey(bad, "library-fines-charged").problems).toBeGreaterThan(0);
    } finally {
      await m.prisma.studentFeeCharge.update({ where: { id: live.id }, data: { deletedAt: null } });
    }
    const again = await m.runReconciliation(principal);
    for (const k of libraryChecks) expect(mine(byKey(again, k).samples), k).toEqual([]);
  }, 300_000);
});
