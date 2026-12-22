import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { integrationEnabled } from "../test-scope";
import { protectedCleanup } from "./run-cleanup";
import { ledgerClosureSteps } from "./run-closure";
import { prismaRunner, RunLedger } from "./run-ledger";

/**
 * Phase 7F-M3 — transport allocation import against real Postgres (Test branch only; existing 7A tables). Preview writes
 * nothing; the seat limit counts the file's rows cumulatively; confirm in batches (size 1 here → one transaction per
 * student) creates LIVE allocations with audit rows; a re-run skips everyone; a changed file is refused; an Accountant
 * (transport.read only) is refused. Synthetic data; everything removed in afterAll.
 */
const enabled = integrationEnabled();
const load = async () => ({
  ...(await import("@/lib/db")),
  ...(await import("@/lib/auth/session")),
  ...(await import("@/lib/csv")),
  ...(await import("@/modules/transport/vehicles.service")),
  ...(await import("@/modules/transport/fare-slabs.service")),
  ...(await import("@/modules/transport/routes.service")),
  ...(await import("@/modules/transport/transport-import.service")),
  ...(await import("@/modules/transport/transport-import.rules")),
});
const m = enabled ? await load() : (null as unknown as Awaited<ReturnType<typeof load>>);

describe.skipIf(!enabled)("transport allocation import (integration)", () => {
  const run = `ti${Date.now().toString(36)}`;
  /** Exact ids this run created (owner rule 2026-12-16): afterAll deletes only these and rows found through them. */
  let ledger: RunLedger | undefined;
  /** Records a row this run created and returns it. */
  const own = <T extends { id: string } | null | undefined>(table: string, row: T): T => {
    ledger!.record(table, row?.id);
    return row;
  };
  const tag = Math.random().toString(36).slice(2, 6).toUpperCase().replace(/[^A-Z0-9]/g, "Q");
  const Y = 2100 + Math.floor(Math.random() * 700);
  const d = (s: string) => new Date(`${s}T00:00:00.000Z`);
  type Ctx = NonNullable<Awaited<ReturnType<typeof m.validateSessionToken>>>;
  let manager: Ctx, accountant: Ctx;
  let sessionId: string, classId: string, vehicleId: string;
  const codes: string[] = [];
  const students: string[] = [];

  async function user(suffix: string, roleKey: string) {
    const role = await m.prisma.role.findUniqueOrThrow({ where: { key: roleKey } });
    return own("user", await m.prisma.user.create({ data: { username: `${run}-${suffix}`, displayName: `Synthetic ${suffix}`, passwordHash: "x", roles: { create: { roleId: role.id } } } }));
  }
  const login = async (id: string) => (await m.validateSessionToken((await m.createSession(id, { long: false })).token))!;
  const file = (rows: string[][]) => ({ bytes: new TextEncoder().encode(m.toCsv([...m.TRANSPORT_IMPORT_HEADER], rows)), fileName: "transport.csv" });
  const row = (i: number) => [codes[i]!, `${tag}R1`, "Main gate", "Both", ""];

  beforeAll(async () => {
    await (await import("./catalog-setup")).ensureCatalog();
    ledger = await RunLedger.begin(prismaRunner(m.prisma), run, "transport-import");
    manager = await login((await user("tm", "TRANSPORT_MANAGER")).id);
    accountant = await login((await user("acc", "ACCOUNTANT")).id);
    sessionId = (own("academic_session", await m.prisma.academicSession.create({ data: { name: `${run}-${Y}`, startDate: d(`${Y}-04-01`), endDate: d(`${Y + 1}-03-31`), status: "ACTIVE" } }))).id;
    classId = (own("school_class", await m.prisma.schoolClass.create({ data: { code: `${tag}C6`, name: `${run} six`, nameKey: `${run} six`, numericLevel: 6 } }))).id;
    const sectionId = (await m.prisma.section.create({ data: { academicSessionId: sessionId, classId, name: "A", nameKey: "a", code: `${tag}C6-A`, capacity: 40 } })).id;
    for (let n = 0; n < 3; n++) {
      const s = await m.prisma.student.create({
        data: { studentCode: `${tag}-TI-${n}`, admissionNo: `${tag}-TJ-${n}`, firstName: "Synthetic", fullName: `Synthetic Rider ${n}`, fullNameNormalized: `synthetic rider ${n}`, dob: d("2090-06-01"), gender: "OTHER", admissionDate: d(`${Y}-04-01`), admittedSessionId: sessionId },
      });
      students.push(s.id);
      codes.push(`${tag}-TI-${n}`);
      await m.prisma.studentEnrollment.create({ data: { studentId: s.id, academicSessionId: sessionId, sectionId, enrolledOn: d(`${Y}-04-01`) } });
    }
    vehicleId = (own("transport_vehicle", await m.createVehicle(manager, { registrationNo: `ZX${tag}2I`, label: `Van ${run}`, kind: "VAN", seatingCapacity: 2, ownership: "OWNED", contractorName: null }))).id;
    const slab = (own("transport_fare_slab", await m.createFareSlab(manager, { academicSessionId: sessionId, name: `Zone ${run}`, amount: "1500.00", oneWayAmount: null }))).id;
    const routeId = (await m.createRoute(manager, { academicSessionId: sessionId, code: `${tag}R1`, name: "Route 1", vehicleId, driverCrewId: null, attendantCrewId: null, seatCap: null })).id;
    await m.createStop(manager, { routeId, name: "Main gate", pickupTime: "07:10", dropTime: "14:20", fareSlabId: slab });
  }, 300_000);

  afterAll(async () => {
    const { prisma } = m;
    if (!prisma) return;
    try {
      if (!ledger) return; // beforeAll failed before anything was created
      const db = prismaRunner(prisma);
      // Exact ids only: the ledger's rows and the rows that hang off them (foreign keys, created in this run).
      await protectedCleanup(db, ledger, (await ledgerClosureSteps(db, ledger)).steps);
    } finally {
      await prisma.$disconnect();
    }
  }, 300_000);

  it("the seat limit counts the file's rows: 3 students on a 2-seat route → row 4 refused, nothing written", async () => {
    const p = await m.previewTransportImport(manager, { sessionId, ...file([row(0), row(1), row(2)]) });
    expect(p.canConfirm).toBe(false);
    expect(p.plan.problems).toEqual([{ row: 4, message: expect.stringMatching(/full/) }]);
    expect(await m.prisma.studentTransport.count({ where: { academicSessionId: sessionId } })).toBe(0);
  });

  it("confirm in batches creates the allocations with audit; a changed file is refused; a re-run skips everyone", async () => {
    const f = file([row(0), row(1)]);
    const p = await m.previewTransportImport(manager, { sessionId, ...f });
    expect(p.canConfirm).toBe(true);
    await expect(m.confirmTransportImport(manager, { sessionId, digest: p.digest, ...file([row(0)]) })).rejects.toMatchObject({ name: "ConflictError" });
    expect(await m.confirmTransportImport(manager, { sessionId, digest: p.digest, ...f }, { batchSize: 1 })).toEqual({ allocations: 2, skipped: 0, batches: 2 });
    expect(await m.prisma.studentTransport.count({ where: { academicSessionId: sessionId, status: "LIVE" } })).toBe(2);
    expect(await m.prisma.auditLog.count({ where: { action: "transport.import", entityId: sessionId } })).toBe(2);
    const again = await m.previewTransportImport(manager, { sessionId, ...f });
    expect(again.plan.counts).toEqual({ rows: 2, allocations: 0, skipped: 2 });
  });

  it("RBAC: an Accountant (transport.read only) can't download, check or import", async () => {
    await expect(m.transportImportTemplate(accountant, "csv")).rejects.toMatchObject({ name: "ForbiddenError" });
    await expect(m.previewTransportImport(accountant, { sessionId, ...file([row(2)]) })).rejects.toMatchObject({ name: "ForbiddenError" });
    await expect(m.confirmTransportImport(accountant, { sessionId, digest: "0".repeat(64), ...file([row(2)]) })).rejects.toMatchObject({ name: "ForbiddenError" });
  });
});
