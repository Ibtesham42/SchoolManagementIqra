import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { integrationEnabled } from "../test-scope";
import { discoverIds, idStep, ledgerUserSteps, linkStep, protectedCleanup } from "./run-cleanup";
import { prismaRunner, RunLedger } from "./run-ledger";

/**
 * Phase 5A-M4 invoice generation against real Postgres (Neon Test only, S-05 guard; skipped without TEST_DATABASE_URL).
 * Preview → issue (consecutive numbers, idempotent re-run, joiner not billed, new-admission head, approved concession,
 * extra charge attached) → structure frozen exactly (KI-103) → re-pricing on approval (FC6) → cancel + re-issue with
 * the charge billed again → ledger. Needs migrations 20261124000000 + 20261125000000 and the Phase 5 catalog on Test.
 */
const enabled = integrationEnabled();

const load = async () => ({
  ...(await import("@/lib/db")),
  ...(await import("@/lib/auth/session")),
  ...(await import("@/lib/errors")),
  ...(await import("@/modules/fees/setup.service")),
  ...(await import("@/modules/fees/concessions.service")),
  ...(await import("@/modules/fees/invoices.service")),
  ...(await import("@/modules/settings/settings.service")),
});
const m = enabled ? await load() : (null as unknown as Awaited<ReturnType<typeof load>>);

describe.skipIf(!enabled)("fee invoices (integration)", () => {
  const run = `fi${Date.now().toString(36)}`;
  const tag = Math.random().toString(36).slice(2, 6).toUpperCase();
  const Y = 2100 + Math.floor(Math.random() * 700);
  const d = (s: string) => new Date(`${s}T00:00:00.000Z`);
  type Ctx = NonNullable<Awaited<ReturnType<typeof m.validateSessionToken>>>;
  let accountant: Ctx, principal: Ctx;
  let sessionId: string, closedPrior: string, classId: string, tui: string, adm: string, q1: string, q2: string, structureId: string;
  const students: string[] = [];
  let formatsBefore: { feeReceipt: string | null; feeInvoice: string | null } = { feeReceipt: null, feeInvoice: null };
  /** Exact ids this run created (owner rule 2026-12-16): afterAll deletes only these and rows found through them. */
  let ledger: RunLedger | undefined;
  /** Records the id of a row this run created and returns it. */
  const rec = (table: string, row: { id: string } | null | undefined) => {
    ledger!.record(table, row?.id);
    return row!.id;
  };

  async function user(suffix: string, roleKey: string) {
    const role = await m.prisma.role.findUniqueOrThrow({ where: { key: roleKey } });
    const u = await m.prisma.user.create({ data: { username: `${run}-${suffix}`, displayName: `Synthetic ${suffix}`, passwordHash: "x", roles: { create: { roleId: role.id } } } });
    rec("user", u);
    return u;
  }
  const login = async (id: string) => (await m.validateSessionToken((await m.createSession(id, { long: false })).token))!;

  beforeAll(async () => {
    await (await import("./catalog-setup")).ensureCatalog();
    ledger = await RunLedger.begin(prismaRunner(m.prisma), run, "fees-invoices");
    accountant = await login((await user("acc", "ACCOUNTANT")).id);
    principal = await login((await user("prin", "PRINCIPAL")).id);
    formatsBefore = await m.getFeeNumberFormats(accountant);
    // Once any invoice or receipt has a number only settings.manage may change the formats (FC12): a School Admin sets them.
    await m.updateFeeNumberFormats(await login((await user("fmt", "SCHOOL_ADMIN")).id), { feeReceipt: `R${tag}/{SEQ:5}`, feeInvoice: `I${tag}/{SEQ:5}` });
    sessionId = rec("academic_session", await m.prisma.academicSession.create({ data: { name: `${run}-${Y}`, startDate: d(`${Y}-04-01`), endDate: d(`${Y + 1}-03-31`), status: "ACTIVE" } }));
    closedPrior = rec("academic_session", await m.prisma.academicSession.create({ data: { name: `${run}-${Y - 1}`, startDate: d(`${Y - 1}-04-01`), endDate: d(`${Y}-03-31`), status: "CLOSED" } }));
    classId = rec("school_class", await m.prisma.schoolClass.create({ data: { code: `${tag}C5`, name: `${run} five`, nameKey: `${run} five`, numericLevel: 5 } }));
    const sectionId = rec("section", await m.prisma.section.create({ data: { academicSessionId: sessionId, classId, name: "A", nameKey: "a", code: `${tag}C5-A`, capacity: 40 } }));
    const pupils = [
      { n: 1, admitted: sessionId, enrolledOn: `${Y}-04-01` }, // new admission
      { n: 2, admitted: undefined, enrolledOn: `${Y}-04-01` }, // existing (admitted before this session)
      { n: 3, admitted: sessionId, enrolledOn: `${Y}-08-01` }, // joins after Q1
    ];
    for (const p of pupils) {
      const s = await m.prisma.student.create({
        data: { studentCode: `${tag}-STU-${p.n}`, admissionNo: `${tag}-ADM-${p.n}`, firstName: "Synthetic", fullName: `Synthetic Pupil ${p.n}`, fullNameNormalized: `synthetic pupil ${p.n}`, dob: d("2090-06-01"), gender: "OTHER", admissionDate: d(p.enrolledOn), admittedSessionId: p.admitted ?? closedPrior },
      });
      students.push(rec("student", s));
      rec("student_enrollment", await m.prisma.studentEnrollment.create({ data: { studentId: s.id, academicSessionId: sessionId, sectionId, enrolledOn: d(p.enrolledOn) } }));
    }
    tui = rec("fee_category", await m.createFeeCategory(accountant, { code: `${tag}TUI`, name: `${run} Tuition`, kind: "REGULAR", appliesTo: "ALL" }));
    adm = rec("fee_category", await m.createFeeCategory(accountant, { code: `${tag}ADM`, name: `${run} Admission`, kind: "ONE_TIME", appliesTo: "NEW_ADMISSION" }));
    q1 = rec("fee_installment", await m.createFeeInstallment(accountant, { academicSessionId: sessionId, name: "Q1", dueOn: `${Y}-04-10`, sortOrder: 0 }));
    q2 = rec("fee_installment", await m.createFeeInstallment(accountant, { academicSessionId: sessionId, name: "Q2", dueOn: `${Y}-10-10`, sortOrder: 1 }));
    structureId = rec("fee_structure", await m.createFeeStructure(accountant, {
      academicSessionId: sessionId,
      classId,
      name: "Five",
      items: [
        { categoryId: tui, installmentId: q1, amount: "3000.00" },
        { categoryId: tui, installmentId: q2, amount: "3000.00" },
        { categoryId: adm, installmentId: q1, amount: "5000.00" },
      ],
    }));
  }, 180_000);

  afterAll(async () => {
    const { prisma } = m;
    if (!prisma) return;
    try {
      // Shared Test settings back as they were.
      const s = await prisma.schoolSetting.findUnique({ where: { id: "default" }, select: { idFormats: true } });
      if (s) {
        const f = { ...((s.idFormats ?? {}) as Record<string, unknown>) };
        for (const k of ["feeReceipt", "feeInvoice"] as const) {
          if (formatsBefore[k]) f[k] = formatsBefore[k];
          else delete f[k];
        }
        await prisma.schoolSetting.update({ where: { id: "default" }, data: { idFormats: f as object } });
      }
      if (!ledger) return; // beforeAll failed before anything was created
      const db = prismaRunner(prisma);
      const sessions = ledger.ids("academic_session");
      const bySession = [{ column: "academic_session_id", in: sessions }];
      // Rows the services created for this run's sessions: invoices (and their items), student concessions, extra
      // charges, structures (the copy included) and their items. Found by exact run-owned parent ids, deleted by id.
      const invoices = await discoverIds(db, ledger, "fee_invoice", bySession);
      const invoiceItems = await discoverIds(db, ledger, "fee_invoice_item", [{ column: "invoice_id", in: invoices }]);
      const studentConcessions = await discoverIds(db, ledger, "student_concession", bySession);
      const charges = await discoverIds(db, ledger, "student_fee_charge", bySession);
      const structures = await discoverIds(db, ledger, "fee_structure", bySession);
      const structureItems = await discoverIds(db, ledger, "fee_structure_item", [{ column: "structure_id", in: structures }]);
      ledger.record("fee_invoice", ...invoices);
      ledger.record("fee_invoice_item", ...invoiceItems);
      ledger.record("student_concession", ...studentConcessions);
      ledger.record("student_fee_charge", ...charges);
      ledger.record("fee_structure", ...structures);
      ledger.record("fee_structure_item", ...structureItems);
      const concessions = ledger.ids("fee_concession");
      await protectedCleanup(db, ledger, [
        await idStep(db, ledger, "fee_invoice_item", invoiceItems, [{ column: "invoice_id", in: invoices }]),
        await idStep(db, ledger, "fee_invoice", invoices, bySession),
        await idStep(db, ledger, "student_concession", studentConcessions, bySession),
        await linkStep(db, ledger, "fee_concession_category", "concession_id", "fee_concession", concessions),
        await idStep(db, ledger, "fee_concession", concessions),
        await idStep(db, ledger, "student_fee_charge", charges, bySession),
        await idStep(db, ledger, "fee_structure_item", structureItems, [{ column: "structure_id", in: structures }]),
        await idStep(db, ledger, "fee_structure", ledger.ids("fee_structure"), bySession),
        await idStep(db, ledger, "fee_installment", ledger.ids("fee_installment"), bySession),
        await idStep(db, ledger, "fee_category", ledger.ids("fee_category")),
        await idStep(db, ledger, "student_enrollment", ledger.ids("student_enrollment"), bySession),
        await idStep(db, ledger, "student", ledger.ids("student")),
        await idStep(db, ledger, "section", ledger.ids("section"), bySession),
        await idStep(db, ledger, "school_class", ledger.ids("school_class")),
        await idStep(db, ledger, "academic_session", sessions),
        ...(await ledgerUserSteps(db, ledger)),
      ]);
    } finally {
      await prisma.$disconnect();
    }
  }, 180_000);

  it("preview → issue: billable students only, admission fee for new admissions, concession and charge applied, consecutive numbers", async () => {
    const [p1, p2, p3] = students;
    const sib = rec("fee_concession", await m.createConcession(accountant, { code: `${tag}SIB`, name: `${run} Sibling`, kind: "CONCESSION", calc: "PERCENT", value: "10", categoryIds: [tui] }));
    const prop = (await m.proposeConcession(accountant, { studentId: p2, academicSessionId: sessionId, concessionId: sib, reason: "Sibling in class 8" }))!.id;
    await m.decideConcession(principal, { id: prop, version: 1, decision: "APPROVE" });
    await m.addCharge(accountant, { studentId: p1, academicSessionId: sessionId, installmentId: q1, categoryId: tui, amount: "250.00", note: "Science club" });
    const run1 = { academicSessionId: sessionId, classId, installmentId: q1 };
    // Review M2: readers can't preview or issue.
    await expect(m.previewInvoices(principal, run1)).rejects.toBeInstanceOf(m.ForbiddenError);
    await expect(m.issueInvoices(principal, run1)).rejects.toBeInstanceOf(m.ForbiddenError);
    const preview = await m.previewInvoices(accountant, run1);
    expect(preview.counts).toMatchObject({ roster: 3, notBillable: 1, toIssue: 2 });
    const byStudent = new Map(preview.rows.map((r) => [r.studentId, r]));
    expect(byStudent.get(p1)?.total).toBe("8250.00"); // 3000 + 5000 admission + 250 charge
    expect(byStudent.get(p2)?.total).toBe("2700.00"); // 3000 − 10 %
    expect(byStudent.has(p3)).toBe(false); // joined after Q1
    expect(await m.prisma.feeInvoice.count({ where: { academicSessionId: sessionId } })).toBe(0); // preview wrote nothing
    // Review L3: issuing with figures that differ from the preview is refused.
    await expect(m.issueInvoices(accountant, run1, { count: preview.counts.toIssue, total: "1.00", structureId })).rejects.toThrow(/figures changed/);
    expect((await m.issueInvoices(accountant, run1, { count: preview.counts.toIssue, total: preview.total, structureId }))!.issued).toBe(2);
    const list = await m.listInvoices(principal, run1);
    const nos = list.map((i) => Number(i.invoiceNo.split("/")[1])).sort((a, b) => a - b);
    expect(nos[1] - nos[0]).toBe(1);
    // Idempotent re-run.
    expect((await m.issueInvoices(accountant, run1))!.issued).toBe(0);
    // The charge is now billed.
    expect((await m.listCharges(accountant, sessionId))[0]).toMatchObject({ invoiced: true });
    // Review M3: a new charge for an installment already invoiced is refused (it would never be billed).
    await expect(m.addCharge(accountant, { studentId: p1, academicSessionId: sessionId, installmentId: q1, categoryId: tui, amount: "10.00", note: "Late add" })).rejects.toThrow(/already issued/);
  });

  it("the invoiced structure is frozen exactly (KI-103); a copy stays editable", async () => {
    const st = (await m.listFeeStructures(accountant, sessionId)).find((s) => s.id === structureId)!;
    expect(st.frozen).toBe(true);
    await expect(m.updateFeeStructure(accountant, { id: structureId, version: st.version, name: "Five", items: [{ categoryId: tui, installmentId: q1, amount: "1.00" }] })).rejects.toThrow(/fixed/);
    const copy = await m.copyFeeStructure(accountant, { id: structureId, name: "Five (new)" });
    const c = (await m.listFeeStructures(accountant, sessionId)).find((s) => s.id === copy!.id)!;
    expect(c.frozen).toBe(false);
  });

  it("approving a concession re-prices the student's unpaid invoices (FC6)", async () => {
    const [p1] = students;
    const merit = rec("fee_concession", await m.createConcession(accountant, { code: `${tag}MER`, name: `${run} Merit`, kind: "SCHOLARSHIP", calc: "FIXED", value: "1000", categoryIds: [tui] }));
    const prop = (await m.proposeConcession(accountant, { studentId: p1, academicSessionId: sessionId, concessionId: merit, reason: "Merit list" }))!.id;
    await m.decideConcession(principal, { id: prop, version: 1, decision: "APPROVE" });
    const ledger = await m.getStudentFeeLedger(principal, p1);
    expect(ledger.invoices.find((i) => !i.cancelled)).toMatchObject({ concession: "1000.00", total: "7250.00" });
  });

  it("cancel (unpaid only) and re-issue bills the extra charge again; the ledger shows both", async () => {
    const [p1] = students;
    const inv = (await m.listInvoices(accountant, { academicSessionId: sessionId, installmentId: q1 })).find((i) => i.studentId === p1)!;
    await expect(m.cancelInvoice(principal, { id: inv.id, version: inv.version, reason: "Wrong amounts" })).rejects.toBeInstanceOf(m.ForbiddenError);
    await m.cancelInvoice(accountant, { id: inv.id, version: inv.version, reason: "Wrong amounts" });
    expect((await m.listCharges(accountant, sessionId)).filter((c) => !c.invoiced)).toHaveLength(1);
    expect((await m.issueInvoices(accountant, { academicSessionId: sessionId, classId, installmentId: q1 }))!.issued).toBe(1);
    const ledger = await m.getStudentFeeLedger(principal, p1);
    expect(ledger.invoices.map((i) => i.cancelled).sort()).toEqual([false, true]);
    expect(ledger.balance).toBe("7250.00");
    // Audit rows carry ids, counts and batch totals — no cancel reason.
    const rows = await m.prisma.auditLog.findMany({ where: { entityType: "FeeInvoice", entityId: inv.id }, select: { after: true } });
    expect(JSON.stringify(rows)).not.toMatch(/Wrong amounts/);
  });
});
