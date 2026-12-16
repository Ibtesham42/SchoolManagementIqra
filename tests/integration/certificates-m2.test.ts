import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { integrationEnabled } from "../test-scope";

/**
 * Phase 7C-M2 / M3 against real Postgres (Test branch only, S-05 guard). PHASE_7_PLAN 7C acceptance:
 * - serials: 20 parallel issues → 20 distinct consecutive numbers; no format → refused and no number used; a render
 *   failure leaves ISSUING and "finish" completes with the SAME number; cancelled keeps the number; a duplicate has the
 *   same number and the copy it replaces stops verifying; the verification code is never in the audit log;
 * - TC: ACTIVE student refused; issuer = preparer refused (Super Admin too); a second TC refused while one is live;
 *   dues → acknowledgement required; the amount hidden from an issuer without fee.read; tcRequiresClearance blocks;
 * - RBAC: Admission Officer prepares but can't issue; Teacher can't read the register.
 * Certificate formats / the clearance switch are set for this suite and put back in afterAll. In-memory storage driver.
 */
const enabled = integrationEnabled();

const load = async () => ({
  ...(await import("@/lib/db")),
  ...(await import("@/lib/auth/session")),
  ...(await import("@/lib/storage/driver")),
  ...(await import("@/lib/verification-code")),
  ...(await import("@/modules/documents/documents.service")),
  ...(await import("@/modules/fees/setup.service")),
  ...(await import("@/modules/fees/invoices.service")),
  ...(await import("@/modules/certificates/certificates.service")),
});
const m = enabled ? await load() : (null as unknown as Awaited<ReturnType<typeof load>>);

describe.skipIf(!enabled)("Certificates 7C-M2 / M3 (integration)", () => {
  const run = `ct${Date.now().toString(36)}`;
  const tag = Math.random().toString(36).slice(2, 6).toUpperCase().replace(/[^A-Z0-9]/g, "Q");
  const Y = 2100 + Math.floor(Math.random() * 700);
  const d = (s: string) => new Date(`${s}T00:00:00.000Z`);
  type Ctx = NonNullable<Awaited<ReturnType<typeof m.validateSessionToken>>>;
  let principal: Ctx, vp: Ctx, officer: Ctx, teacher: Ctx, accountant: Ctx, superAdmin: Ctx, bareIssuer: Ctx;
  let sessionId: string, classId: string, q1: string, roleId: string;
  const students: string[] = [];
  let before: { idFormats: unknown; features: unknown; currentAcademicSessionId: string | null } | null = null; // null = never read
  // Unique per run so the shared Test counters never collide with earlier runs.
  const FORMATS = { certBonafide: `B${tag}/{SEQ:4}`, certCharacter: `C${tag}/{SEQ:4}`, certTransfer: `T${tag}/{SEQ:4}` };

  async function user(suffix: string, roleKey: string) {
    const role = await m.prisma.role.findUniqueOrThrow({ where: { key: roleKey } });
    return m.prisma.user.create({ data: { username: `${run}-${suffix}`, displayName: `Synthetic ${suffix}`, passwordHash: "x", roles: { create: { roleId: role.id } } } });
  }
  const login = async (id: string) => (await m.validateSessionToken((await m.createSession(id, { long: false })).token))!;
  const cert = (id: string) => m.prisma.certificate.findUniqueOrThrow({ where: { id }, select: { id: true, status: true, serialNo: true, version: true, documentId: true, copyKind: true } });
  const leave = async (i: number) => {
    await m.prisma.student.update({ where: { id: students[i] }, data: { status: "WITHDRAWN" } });
    await m.prisma.studentEnrollment.updateMany({ where: { studentId: students[i] }, data: { status: "LEFT", leftOn: d(`${Y + 1}-03-31`) } });
  };
  const prepare = (ctx: Ctx, i: number, type: "BONAFIDE" | "CHARACTER" | "TRANSFER") =>
    m.prepareCertificate(ctx, { studentId: students[i], type, fields: type === "BONAFIDE" ? { purpose: "Bank account" } : type === "CHARACTER" ? { conduct: "Good" } : { reasonForLeaving: "Family relocation", conduct: "Good" } });
  const setFormats = (f: Partial<typeof FORMATS>, tcRequiresClearance = false) => m.updateCertificateSettings(superAdmin, { certBonafide: "", certCharacter: "", certTransfer: "", ...f, tcRequiresClearance });

  beforeAll(async () => {
    await (await import("./catalog-setup")).ensureCatalog();
    m.setStorageDriverForTests(new m.MemoryDriver());
    const s = await m.prisma.schoolSetting.findUniqueOrThrow({ where: { id: "default" }, select: { idFormats: true, features: true, currentAcademicSessionId: true } });
    before = { idFormats: s.idFormats, features: s.features, currentAcademicSessionId: s.currentAcademicSessionId };
    principal = await login((await user("prin", "PRINCIPAL")).id);
    vp = await login((await user("vp", "VICE_PRINCIPAL")).id);
    officer = await login((await user("adm", "ADMISSION_OFFICER")).id);
    teacher = await login((await user("teach", "TEACHER")).id);
    accountant = await login((await user("acc", "ACCOUNTANT")).id);
    superAdmin = await login((await user("sa", "SUPER_ADMIN")).id);
    const perm = await m.prisma.permission.findUniqueOrThrow({ where: { key: "certificate.issue" }, select: { id: true } });
    roleId = (await m.prisma.role.create({ data: { key: `${run.toUpperCase()}_ISSUER`, name: `Issuer only ${run}`, permissions: { create: { permissionId: perm.id, scope: "ALL" } } } })).id;
    bareIssuer = await login((await m.prisma.user.create({ data: { username: `${run}-bare`, displayName: "Synthetic bare issuer", passwordHash: "x", roles: { create: { roleId } } } })).id);

    sessionId = (await m.prisma.academicSession.create({ data: { name: `${run}-${Y}`, startDate: d(`${Y}-04-01`), endDate: d(`${Y + 1}-03-31`), status: "ACTIVE" } })).id;
    classId = (await m.prisma.schoolClass.create({ data: { code: `${tag}C9`, name: `${run} nine`, nameKey: `${run} nine`, numericLevel: 9 } })).id;
    const sectionId = (await m.prisma.section.create({ data: { academicSessionId: sessionId, classId, name: "A", nameKey: "a", code: `${tag}C9-A`, capacity: 60 } })).id;
    for (let n = 0; n < 26; n++) {
      const st = await m.prisma.student.create({
        data: { studentCode: `${tag}-CS-${n}`, admissionNo: `${tag}-CA-${n}`, firstName: "Synthetic", fullName: `Synthetic Pupil ${n}`, fullNameNormalized: `synthetic pupil ${n}`, dob: d("2090-06-01"), gender: "FEMALE", admissionDate: d(`${Y}-04-01`), admittedSessionId: sessionId },
      });
      students.push(st.id);
      await m.prisma.studentEnrollment.create({ data: { studentId: st.id, academicSessionId: sessionId, sectionId, enrolledOn: d(`${Y}-04-01`) } });
    }
    await m.prisma.schoolSetting.update({ where: { id: "default" }, data: { currentAcademicSessionId: sessionId } });
    const tui = (await m.createFeeCategory(accountant, { code: `${tag}TUI`, name: `${run} Tuition`, kind: "REGULAR", appliesTo: "ALL" }))!.id;
    q1 = (await m.createFeeInstallment(accountant, { academicSessionId: sessionId, name: "Q1", dueOn: `${Y}-04-10`, sortOrder: 0 }))!.id;
    await m.createFeeStructure(accountant, { academicSessionId: sessionId, classId, name: "Nine", items: [{ categoryId: tui, installmentId: q1, amount: "1500.00" }] });
  }, 300_000);

  afterAll(async () => {
    const { prisma } = m;
    if (!prisma) return;
    // Restore only what beforeAll actually read: a setup that failed earlier must not write defaults over real settings (KI-118 follow-up).
    if (before) await prisma.schoolSetting.update({ where: { id: "default" }, data: { idFormats: (before.idFormats ?? {}) as object, features: (before.features ?? {}) as object, currentAcademicSessionId: before.currentAcademicSessionId } });
    const certs = await prisma.certificate.findMany({ where: { studentId: { in: students } }, select: { id: true, documentId: true, duplicateOfId: true } });
    // A DUPLICATE must point at its original (CHECK certificate_duplicate), so delete leaves first: rows nothing points at.
    let left = certs;
    while (left.length) {
      const pointedAt = new Set(left.map((c) => c.duplicateOfId).filter(Boolean));
      const leaves = left.filter((c) => !pointedAt.has(c.id)).map((c) => c.id);
      if (!leaves.length) break;
      await prisma.certificate.deleteMany({ where: { id: { in: leaves } } });
      left = left.filter((c) => !leaves.includes(c.id));
    }
    const docIds = certs.map((c) => c.documentId).filter((x): x is string => !!x);
    const files = await prisma.generatedDocument.findMany({ where: { id: { in: docIds } }, select: { fileId: true } });
    await prisma.generatedDocument.deleteMany({ where: { id: { in: docIds } } });
    await prisma.storedFile.deleteMany({ where: { id: { in: files.map((f) => f.fileId).filter((x): x is string => !!x) } } });
    await prisma.feeInvoiceItem.deleteMany({ where: { invoice: { academicSessionId: sessionId } } });
    await prisma.feeInvoice.deleteMany({ where: { academicSessionId: sessionId } });
    await prisma.studentFeeCharge.deleteMany({ where: { academicSessionId: sessionId } });
    await prisma.feeStructure.deleteMany({ where: { academicSessionId: sessionId } });
    await prisma.feeInstallment.deleteMany({ where: { academicSessionId: sessionId } });
    await prisma.feeCategory.deleteMany({ where: { code: { startsWith: tag } } });
    await prisma.studentEnrollment.deleteMany({ where: { academicSessionId: sessionId } });
    await prisma.student.deleteMany({ where: { id: { in: students } } });
    await prisma.section.deleteMany({ where: { academicSessionId: sessionId } });
    await prisma.schoolClass.deleteMany({ where: { id: classId } });
    await prisma.academicSession.deleteMany({ where: { id: sessionId } });
    // The shared counters (cert_*:all) stay: a counter is never lowered.
    await prisma.userRole.deleteMany({ where: { roleId } });
    await prisma.user.deleteMany({ where: { username: { startsWith: run } } });
    await prisma.role.deleteMany({ where: { id: roleId } });
    await prisma.$disconnect();
  }, 300_000);

  it("RBAC: Teacher can't read the register; Admission Officer prepares but can't issue; no format → refused, no number used", async () => {
    await expect(m.listCertificates(teacher, { type: "", status: "", q: "", page: 1 })).rejects.toMatchObject({ name: "ForbiddenError" });
    await setFormats({});
    const { id } = await prepare(officer, 0, "BONAFIDE");
    await expect(m.issueCertificate(officer, { id, version: 1, clearanceAck: false })).rejects.toMatchObject({ name: "ForbiddenError" });
    await expect(m.issueCertificate(principal, { id, version: 1, clearanceAck: false })).rejects.toThrow(/number format first/);
    expect(await cert(id)).toMatchObject({ status: "DRAFT", serialNo: null, version: 1 });
  });

  it("bad formats are refused; the start number moves the counter forward only before the first issue", async () => {
    await expect(setFormats({ certBonafide: "NOPE" })).rejects.toMatchObject({ name: "ValidationError" });
    await setFormats(FORMATS);
    // Shared Test counter: start relative to wherever earlier runs left it.
    const counter = (await m.prisma.sequenceCounter.findUnique({ where: { key: "cert_bonafide:all" }, select: { value: true } }))?.value ?? 0;
    const start = counter + 40;
    await m.setCertificateStartNumber(superAdmin, { type: "BONAFIDE", next: start });
    const { id } = (await m.listCertificates(principal, { type: "BONAFIDE", status: "DRAFT", q: "", page: 1 })).rows.find((r) => r.studentId === students[0])!;
    const r = await m.issueCertificate(principal, { id, version: 1, clearanceAck: false });
    expect(r.serialNo).toBe(`B${tag}/${String(start).padStart(4, "0")}`);
    expect(await cert(id)).toMatchObject({ status: "ISSUED" });
    await expect(m.setCertificateStartNumber(superAdmin, { type: "BONAFIDE", next: 5 })).rejects.toThrow(/already been issued/);
    // After the first issue only settings.manage may change the format.
    await expect(m.updateCertificateSettings(principal, { ...FORMATS, certBonafide: `X${tag}/{SEQ}`, tcRequiresClearance: false })).rejects.toMatchObject({ name: "ForbiddenError" });
    const pdf = await m.downloadCertificate(principal, id);
    expect(pdf.bytes.subarray(0, 5).toString()).toBe("%PDF-");
    await expect(m.downloadCertificate(officer, id)).rejects.toMatchObject({ name: "ForbiddenError" });
  });

  it("20 parallel issues → 20 distinct consecutive numbers", async () => {
    const ids: string[] = [];
    for (let i = 1; i <= 20; i++) ids.push((await prepare(officer, i, "CHARACTER")).id);
    const results = await Promise.allSettled(ids.map((id, k) => m.issueCertificate(k % 2 ? principal : vp, { id, version: 1, clearanceAck: false })));
    const ok = results.filter((r): r is PromiseFulfilledResult<{ id: string; serialNo: string }> => r.status === "fulfilled").map((r) => r.value.serialNo);
    const why = results.flatMap((r) => (r.status === "rejected" ? [`${(r.reason as Error).name}: ${(r.reason as Error).message}`] : []));
    expect(ok, why.join(" | ")).toHaveLength(20);
    const nums = ok.map((s) => Number(s.split("/")[1])).sort((a, b) => a - b);
    expect(new Set(nums).size).toBe(20);
    expect(nums[19] - nums[0]).toBe(19);
  }, 180_000);

  it("a render failure leaves ISSUING with its number; finish completes with the SAME number", async () => {
    const { id } = await prepare(officer, 21, "BONAFIDE");
    const key = process.env.DOCUMENT_VERIFICATION_KEY;
    delete process.env.DOCUMENT_VERIFICATION_KEY; // the document step fails after transaction 1 committed
    try {
      await expect(m.issueCertificate(principal, { id, version: 1, clearanceAck: false })).rejects.toThrow(/Finish issuing/);
    } finally {
      process.env.DOCUMENT_VERIFICATION_KEY = key;
    }
    const mid = await cert(id);
    expect(mid).toMatchObject({ status: "ISSUING", documentId: null });
    const last = (await m.prisma.sequenceCounter.findUniqueOrThrow({ where: { key: "cert_bonafide:all" }, select: { value: true } })).value;
    expect(mid.serialNo).toBe(`B${tag}/${String(last).padStart(4, "0")}`);
    const done = await m.finishIssuingCertificate(vp, { id, version: mid.version });
    expect(done.serialNo).toBe(mid.serialNo);
    expect(await cert(id)).toMatchObject({ status: "ISSUED", serialNo: mid.serialNo });
    // Review L3: the finisher is recorded as the issuer.
    expect((await m.prisma.certificate.findUniqueOrThrow({ where: { id }, select: { issuedById: true } })).issuedById).toBe(vp.userId);
  });

  it("cancel keeps the number and revokes; a duplicate keeps the number and the replaced copy stops verifying; no code in the audit log", async () => {
    const { id } = await prepare(officer, 22, "BONAFIDE");
    await m.issueCertificate(principal, { id, version: 1, clearanceAck: false });
    const issued = await cert(id);
    const dup = await m.duplicateCertificate(vp, { id, version: issued.version, reason: "Original lost" });
    const d1 = await cert(dup.id);
    expect(d1).toMatchObject({ status: "ISSUED", copyKind: "DUPLICATE", serialNo: issued.serialNo });
    expect((await m.prisma.generatedDocument.findUniqueOrThrow({ where: { id: issued.documentId! }, select: { revokedAt: true } })).revokedAt).not.toBeNull();
    expect((await m.prisma.generatedDocument.findUniqueOrThrow({ where: { id: d1.documentId! }, select: { revokedAt: true } })).revokedAt).toBeNull();
    await expect(m.duplicateCertificate(vp, { id, version: (await cert(id)).version, reason: "Again" })).rejects.toThrow(/already been replaced/);
    await expect(m.downloadCertificate(principal, id)).rejects.toThrow(/can't be printed again/); // review L2
    expect((await m.getCertificate(principal, id)).actions).not.toContain("download");
    await expect(m.cancelCertificate(principal, { id, version: (await cert(id)).version, reason: "Wrong copy" })).rejects.toThrow(/duplicate/);
    await m.cancelCertificate(principal, { id: dup.id, version: d1.version, reason: "Issued in error" });
    expect(await cert(dup.id)).toMatchObject({ status: "CANCELLED", serialNo: issued.serialNo });
    expect((await m.prisma.generatedDocument.findUniqueOrThrow({ where: { id: d1.documentId! }, select: { revokedAt: true } })).revokedAt).not.toBeNull();
    const audits = await m.prisma.auditLog.findMany({ where: { entityId: { in: [id, dup.id, issued.documentId!, d1.documentId!] } }, select: { after: true } });
    expect(JSON.stringify(audits)).not.toMatch(/[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}/); // the printed code shape (groups of 4)
  });

  it("TC: ACTIVE refused; maker ≠ checker (Super Admin too); one live original; dues → acknowledgement; amount hidden without fee.read; clearance switch blocks", async () => {
    await expect(prepare(officer, 23, "TRANSFER")).rejects.toThrow(/leaving/);
    await leave(23);
    await m.issueInvoices(accountant, { academicSessionId: sessionId, classId, installmentId: q1 });
    const { id } = await prepare(superAdmin, 23, "TRANSFER");
    await expect(prepare(officer, 23, "TRANSFER")).rejects.toMatchObject({ name: "ConflictError" });
    await expect(m.issueCertificate(superAdmin, { id, version: 1, clearanceAck: true })).rejects.toThrow(/someone other/);

    const asBare = await m.getCertificate(bareIssuer, id);
    expect(asBare.clearance).toMatchObject({ hasFeeDues: true, feesOutstanding: null });
    expect(JSON.stringify(asBare)).not.toContain("1500");
    expect((await m.getCertificate(principal, id)).clearance?.feesOutstanding).toBe("1500.00");

    await expect(m.issueCertificate(principal, { id, version: 1, clearanceAck: false })).rejects.toThrow(/acknowledgement/);
    await setFormats(FORMATS, true);
    await expect(m.issueCertificate(principal, { id, version: 1, clearanceAck: true })).rejects.toThrow(/requires clearance/);
    await setFormats(FORMATS, false);
    const r = await m.issueCertificate(principal, { id, version: 1, clearanceAck: true });
    expect(r.serialNo).toMatch(new RegExp(`^T${tag}/`));
    const row = await m.prisma.certificate.findUniqueOrThrow({ where: { id }, select: { clearanceAck: true, issuedById: true, preparedById: true } });
    expect(row.clearanceAck).toBe(true);
    expect(row.issuedById).not.toBe(row.preparedById);
    // The CHECK backs the service: a TC row can't carry issuer = preparer.
    await expect(m.prisma.certificate.update({ where: { id }, data: { issuedById: row.preparedById } })).rejects.toThrow();
  });
});
