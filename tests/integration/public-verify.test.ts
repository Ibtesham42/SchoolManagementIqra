import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { integrationEnabled } from "../test-scope";
import { cleanupRun, userSteps } from "./run-cleanup";

/**
 * Phase 8A-M1 — public /verify (ADR-052, KI-037) against the Test database: real registry lookup with hashed codes,
 * certificate facts only for an ISSUED certificate, revocation, the minimal answer shape, the DB rate-limit bucket.
 * Synthetic rows only (own PLANNED session; never the current session or settings). In-memory storage driver.
 */
const enabled = integrationEnabled();

const load = async () => ({
  ...(await import("@/lib/db")),
  ...(await import("@/lib/auth/session")),
  ...(await import("@/lib/storage/driver")),
  ...(await import("@/lib/rate-limit")),
  ...(await import("@/modules/documents/documents.service")),
  ...(await import("@/modules/verification/verification.service")),
});
const m = enabled ? await load() : (null as unknown as Awaited<ReturnType<typeof load>>);

const PDF = Buffer.from("%PDF-1.7\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n");
const d = (s: string) => new Date(`${s}T00:00:00Z`);

describe.skipIf(!enabled)("public document verification (integration)", () => {
  const run = `pv${Date.now().toString(36)}`;
  const ip = `${run}-ip`;
  let adminCtx: Awaited<ReturnType<typeof m.validateSessionToken>>;
  let principalCtx: Awaited<ReturnType<typeof m.validateSessionToken>>;
  let sessionId = "";
  let studentId = "";
  let classId = "";
  const docIds: string[] = [];
  const certIds: string[] = [];
  const userIds: string[] = [];

  async function ctxFor(roleKey: string, suffix: string) {
    const role = await m.prisma.role.findUniqueOrThrow({ where: { key: roleKey } });
    const u = await m.prisma.user.create({ data: { username: `${run}-${suffix}`, displayName: suffix, passwordHash: "x", roles: { create: { roleId: role.id } } } });
    userIds.push(u.id);
    const { token } = await m.createSession(u.id, { long: false });
    return (await m.validateSessionToken(token))!;
  }

  async function issue(type: "CERTIFICATE" | "RECEIPT") {
    let printed = "";
    const r = await m.issueDocument(adminCtx!, { type, subject: { type: "Student", id: studentId }, fileName: "doc.pdf" }, async (code) => {
      printed = code;
      return PDF;
    });
    docIds.push(r.id);
    return { id: r.id, code: printed };
  }

  beforeAll(async () => {
    m.setStorageDriverForTests(new m.MemoryDriver());
    await (await import("./catalog-setup")).ensureCatalog();
    adminCtx = await ctxFor("SCHOOL_ADMIN", "adm");
    principalCtx = await ctxFor("PRINCIPAL", "p");
    sessionId = (await m.prisma.academicSession.create({ data: { name: `${run}-2091`, startDate: d("2091-04-01"), endDate: d("2092-03-31"), status: "PLANNED" } })).id;
    studentId = (
      await m.prisma.student.create({
        data: { studentCode: `${run}-S`, admissionNo: `${run}-A`, firstName: "Synthetic", fullName: "Synthetic Verifier", fullNameNormalized: "synthetic verifier", dob: d("2085-06-01"), gender: "FEMALE", admissionDate: d("2091-04-01"), admittedSessionId: sessionId },
      })
    ).id;
    // A certificate references the (student, session) enrollment.
    const tag = run.slice(-6).toUpperCase();
    classId = (await m.prisma.schoolClass.create({ data: { code: `${tag}V9`, name: `${run} nine`, nameKey: `${run} nine`, numericLevel: 9 } })).id;
    const sectionId = (await m.prisma.section.create({ data: { academicSessionId: sessionId, classId, name: "A", nameKey: "a", code: `${tag}V9-A`, capacity: 60 } })).id;
    await m.prisma.studentEnrollment.create({ data: { studentId, academicSessionId: sessionId, sectionId, enrolledOn: d("2091-04-01") } });
  });

  beforeEach(() => {
    m.resetLocalLimiterForTests();
    m.clearVerifyCacheForTests();
  });

  afterAll(async () => {
    const { prisma } = m;
    // Exact ids only, ownership proven for every step before anything is deleted (run-cleanup.ts); audit_log is never
    // touched (KI-125); the verify rate-limit counter expires on its own (no prefix delete).
    try {
      const tag = run.slice(-6).toUpperCase();
      const files = (await prisma.generatedDocument.findMany({ where: { id: { in: docIds } }, select: { fileId: true } })).map((x) => x.fileId).filter((x): x is string => !!x);
      const enrollments = studentId ? (await prisma.studentEnrollment.findMany({ where: { studentId }, select: { id: true } })).map((x) => x.id) : [];
      const sections = sessionId ? (await prisma.section.findMany({ where: { academicSessionId: sessionId }, select: { id: true } })).map((x) => x.id) : [];
      await cleanupRun(run, [
        { table: "certificate", ids: certIds, owned: (ids) => prisma.certificate.count({ where: { id: { in: ids }, studentId } }), remove: (ids) => prisma.certificate.deleteMany({ where: { id: { in: ids } } }) },
        { table: "generated_document", ids: docIds, owned: (ids) => prisma.generatedDocument.count({ where: { id: { in: ids }, generatedById: { in: userIds } } }), remove: (ids) => prisma.generatedDocument.deleteMany({ where: { id: { in: ids } } }) },
        // Ownership is proven (with every other step) before any delete, while the document rows still link the files.
        { table: "stored_file", ids: files, owned: (ids) => prisma.storedFile.count({ where: { id: { in: ids }, generatedDocument: { id: { in: docIds }, generatedById: { in: userIds } } } }), remove: (ids) => prisma.storedFile.deleteMany({ where: { id: { in: ids } } }) },
        { table: "student_enrollment", ids: enrollments, owned: (ids) => prisma.studentEnrollment.count({ where: { id: { in: ids }, studentId, academicSessionId: sessionId } }), remove: (ids) => prisma.studentEnrollment.deleteMany({ where: { id: { in: ids } } }) },
        { table: "student", ids: studentId ? [studentId] : [], owned: (ids) => prisma.student.count({ where: { id: { in: ids }, studentCode: `${run}-S` } }), remove: (ids) => prisma.student.deleteMany({ where: { id: { in: ids } } }) },
        { table: "section", ids: sections, owned: (ids) => prisma.section.count({ where: { id: { in: ids }, academicSessionId: sessionId, classId } }), remove: (ids) => prisma.section.deleteMany({ where: { id: { in: ids } } }) },
        { table: "school_class", ids: classId ? [classId] : [], owned: (ids) => prisma.schoolClass.count({ where: { id: { in: ids }, code: `${tag}V9` } }), remove: (ids) => prisma.schoolClass.deleteMany({ where: { id: { in: ids } } }) },
        { table: "academic_session", ids: sessionId ? [sessionId] : [], owned: (ids) => prisma.academicSession.count({ where: { id: { in: ids }, name: `${run}-2091` } }), remove: (ids) => prisma.academicSession.deleteMany({ where: { id: { in: ids } } }) },
        ...(await userSteps(prisma, run, userIds)),
      ]);
    } finally {
      m.setStorageDriverForTests(undefined);
      await prisma.$disconnect();
    }
  });

  it("an ISSUED certificate answers with type, serial, date and school only", async () => {
    const doc = await issue("CERTIFICATE");
    const serialNo = `P8${run}/0001`.slice(0, 40);
    const c = await m.prisma.certificate.create({
      data: { type: "BONAFIDE", studentId, academicSessionId: sessionId, serialNo, status: "ISSUED", snapshot: {}, documentId: doc.id, issuedAt: new Date() },
    });
    certIds.push(c.id);
    const out = await m.verifyPublicCode(doc.code.toLowerCase().replace(/-/g, " "), ip);
    expect(out).toMatchObject({ status: "valid", kind: "CERTIFICATE", certificate: { type: "BONAFIDE", serialNo, duplicate: false } });
    expect(Object.keys(out).sort()).toEqual(["certificate", "issuedOn", "issuer", "kind", "status"]);
    const text = JSON.stringify(out);
    for (const secret of [doc.id, c.id, studentId, "Synthetic", run + "-S", run + "-A", "2085"]) expect(text).not.toContain(secret);
  });

  it("a CERTIFICATE document without an ISSUED certificate is not presented as valid", async () => {
    const doc = await issue("CERTIFICATE");
    expect(await m.verifyPublicCode(doc.code, ip)).toEqual({ status: "not_found" });
  });

  it("a receipt verifies without certificate facts; revocation shows once the cache entry expires", async () => {
    const doc = await issue("RECEIPT");
    expect(await m.verifyPublicCode(doc.code, ip)).toMatchObject({ status: "valid", kind: "RECEIPT", certificate: null });
    await m.revokeDocument(principalCtx!, doc.id, "Synthetic revocation");
    m.clearVerifyCacheForTests(); // stands in for the 5-minute lifetime (ADR-052)
    expect(await m.verifyPublicCode(doc.code, ip)).toEqual({ status: "revoked" });
  });

  it("unknown and malformed codes; cache misses spend the per-IP database bucket", async () => {
    expect(await m.verifyPublicCode("0000-0000-0000-0000", ip)).toEqual({ status: "not_found" });
    expect(await m.verifyPublicCode("hello", ip)).toEqual({ status: "invalid" });
    const buckets = await m.prisma.rateLimitBucket.findMany({ where: { key: { startsWith: m.subjectPrefix(m.RULES.verifyPerIp, ip) } }, select: { count: true } });
    expect(buckets.length).toBe(1);
    expect(buckets[0]!.count).toBeGreaterThanOrEqual(1);
    // The bucket key never contains the address or a code.
    const keys = await m.prisma.rateLimitBucket.findMany({ where: { key: { startsWith: m.subjectPrefix(m.RULES.verifyPerIp, ip) } }, select: { key: true } });
    expect(keys.every((k) => !k.key.includes(ip))).toBe(true);
  });
});
