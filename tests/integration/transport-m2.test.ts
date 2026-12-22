import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { integrationEnabled } from "../test-scope";
import { protectedCleanup, superAdminLocked } from "./run-cleanup";
import { ledgerClosureSteps } from "./run-closure";
import { prismaRunner, RunLedger } from "./run-ledger";

/**
 * Phase 7A-M2 — vehicles, vehicle documents, crew and the dashboard against real Postgres (Test branch only, behind
 * the S-05 guard) with the in-memory storage driver. Covers the review 7A-M2 I-1 list: canonical duplicate
 * registration, one current document per type + history, remove → previous current, document / vehicle IDOR, crew
 * eligibility under lock, licence never in audit_log, licence masking per role, identity fixed after creation (M-1),
 * scan retired when the licence changes, RBAC refusals, dashboard thresholds. Synthetic data; removed in afterAll
 * (audit rows stay — append-only).
 */
const enabled = integrationEnabled();

const load = async () => ({
  ...(await import("@/lib/db")),
  ...(await import("@/lib/auth/session")),
  ...(await import("@/lib/errors")),
  ...(await import("@/lib/storage/driver")),
  ...(await import("@/modules/identity/super-admin-guard")),
  ...(await import("@/modules/settings/settings.service")),
  ...(await import("@/modules/transport/vehicles.service")),
  ...(await import("@/modules/transport/vehicle-documents.service")),
  ...(await import("@/modules/transport/crew.service")),
  ...(await import("@/modules/transport/transport-dashboard.service")),
});
const m = enabled ? await load() : (null as unknown as Awaited<ReturnType<typeof load>>);

describe.skipIf(!enabled)("Transport 7A-M2 (integration)", () => {
  const run = `tr${Date.now().toString(36)}`;
  /** Exact ids this run created (owner rule 2026-12-16): afterAll deletes only these and rows found through them. */
  let ledger: RunLedger | undefined;
  /** Records a row this run created and returns it. */
  const own = <T extends { id: string } | null | undefined>(table: string, row: T): T => {
    ledger!.record(table, row?.id);
    return row;
  };
  const tag = Math.random().toString(36).slice(2, 6).toUpperCase();
  type Ctx = NonNullable<Awaited<ReturnType<typeof m.validateSessionToken>>>;
  let manager: Ctx, accountant: Ctx, librarian: Ctx;
  let crewEmployeeId: string, teachingEmployeeId: string;
  const vehicleIds: string[] = [];
  const crewIds: string[] = [];
  let driver: InstanceType<typeof m.MemoryDriver>;
  let settingsBefore: unknown;
  const PDF = (n: number) => ({ bytes: new Uint8Array(Buffer.from(`%PDF-1.7\nsynthetic ${n}\n%%EOF`)), fileName: `doc-${n}.pdf` });
  // Registration numbers unique per run (canonical form: letters + digits).
  const reg = (i: number) => `ZZ${tag.replace(/[^A-Z0-9]/g, "Q")}${String(1000 + i)}`;
  const licence = (i: number) => `DL${tag.replace(/[^A-Z0-9]/g, "Q")}20260${String(1000 + i)}`;
  const iso = (offsetDays: number) => new Date(Date.now() + offsetDays * 86_400_000).toISOString().slice(0, 10);

  async function ctxFor(userId: string): Promise<Ctx> {
    const { token } = await m.createSession(userId, { long: false });
    return (await m.validateSessionToken(token))!;
  }
  async function user(suffix: string, roleKey: string) {
    const role = await m.prisma.role.findUniqueOrThrow({ where: { key: roleKey } });
    return own("user", await m.prisma.user.create({ data: { username: `${run}-${suffix}`, displayName: `Synthetic ${suffix}`, passwordHash: "x", roles: { create: { roleId: role.id } } } }));
  }
  async function newVehicle(i: number, seats = 40) {
    const v = own("transport_vehicle", await m.createVehicle(manager, { registrationNo: reg(i), label: `Bus ${run} ${i}`, kind: "BUS", seatingCapacity: seats, ownership: "OWNED", contractorName: null }));
    vehicleIds.push(v.id);
    return v.id;
  }
  const externalDriver = (i: number) => ({ role: "DRIVER" as const, kind: "EXTERNAL" as const, employeeId: "", externalName: `Synthetic Driver ${run} ${i}`, externalPhone: `95678${String(20000 + i)}`, agency: "Synthetic Agency", licenceNo: licence(i), licenceExpiresOn: iso(400) });

  beforeAll(async () => {
    await (await import("./catalog-setup")).ensureCatalog();
    ledger = await RunLedger.begin(prismaRunner(m.prisma), run, "transport-m2");
    driver = new m.MemoryDriver();
    m.setStorageDriverForTests(driver);
    const [tm, acc, lib, crewUser, teachUser] = await Promise.all([user("tm", "TRANSPORT_MANAGER"), user("acc", "ACCOUNTANT"), user("lib", "LIBRARIAN"), user("crew", "ACCOUNTANT"), user("teach", "TEACHER")]);
    [manager, accountant, librarian] = await Promise.all([tm, acc, lib].map((u) => ctxFor(u.id)));
    const fx = await import("./staff-fixture");
    crewEmployeeId = await fx.linkTeachingEmployee(m.prisma, tag, crewUser.id, { ledger: ledger!, staffType: "NON_TEACHING" });
    teachingEmployeeId = await fx.linkTeachingEmployee(m.prisma, tag, teachUser.id, { ledger: ledger!, staffType: "TEACHING" });
    settingsBefore = (await m.prisma.schoolSetting.findUnique({ where: { id: "default" }, select: { features: true } }))?.features ?? null;
  }, 180_000);

  afterAll(async () => {
    const { prisma } = m;
    if (!prisma) return;
    try {
      // The settings block is shared: put features.transport back exactly as it was.
      if (settingsBefore !== undefined) await prisma.schoolSetting.update({ where: { id: "default" }, data: { features: settingsBefore as never } }).catch(() => undefined);
      if (!ledger) return; // beforeAll failed before anything was created
      const db = prismaRunner(prisma);
      // Exact ids only: the ledger's rows and the rows that hang off them (crew, vehicle documents, licence / document files).
      // The run's users are removed under the Super Admin guard lock, as before.
      await protectedCleanup(db, ledger, (await ledgerClosureSteps(db, ledger, { locked: superAdminLocked(prisma, m.lockSuperAdminGuard) })).steps);
    } finally {
      m.setStorageDriverForTests(undefined);
      await prisma.$disconnect();
    }
  }, 120_000);

  it("RBAC: a role without transport permissions is refused; a reader reads but can't write", async () => {
    await expect(m.listVehicles(librarian)).rejects.toBeInstanceOf(m.ForbiddenError);
    await expect(m.listCrew(librarian)).rejects.toBeInstanceOf(m.ForbiddenError);
    await expect(m.listVehicles(accountant)).resolves.toBeInstanceOf(Array);
    await expect(m.createVehicle(accountant, { registrationNo: reg(99), label: "x", kind: "BUS", seatingCapacity: 10, ownership: "OWNED", contractorName: null })).rejects.toBeInstanceOf(m.ForbiddenError);
  });

  it("vehicles: canonical registration is unique among live vehicles; stale versions are refused", async () => {
    const id = await newVehicle(1);
    // Same number written differently (spaces / dashes / lower case) → the same canonical value → refused.
    const variant = reg(1).toLowerCase().replace(/(..)(.*)/, "$1-$2");
    const dup = (await import("@/modules/transport/transport.schemas")).createVehicleSchema.parse({ registrationNo: variant, label: "Dup", kind: "BUS", seatingCapacity: "30", ownership: "OWNED", contractorName: "" });
    await expect(m.createVehicle(manager, dup)).rejects.toMatchObject({ name: "ValidationError" });
    const v = await m.getVehicle(manager, id);
    await m.updateVehicle(manager, { id, version: v.version, registrationNo: v.registrationNo, label: `Bus ${run} 1A`, kind: "BUS", seatingCapacity: 42, ownership: "OWNED", contractorName: null });
    await expect(m.updateVehicle(manager, { id, version: v.version, registrationNo: v.registrationNo, label: "stale", kind: "BUS", seatingCapacity: 42, ownership: "OWNED", contractorName: null })).rejects.toBeInstanceOf(m.ConflictError);
    const audits = await m.prisma.auditLog.findMany({ where: { entityType: "TransportVehicle", entityId: id }, select: { action: true } });
    expect(audits.map((a) => a.action)).toEqual(expect.arrayContaining(["transport.vehicle.create", "transport.vehicle.update"]));
  });

  it("documents: one current per type, supersede keeps history, remove restores the previous one; number not audited", async () => {
    const id = await newVehicle(2);
    const first = await m.addVehicleDocument(manager, id, { type: "INSURANCE", label: null, number: `POL-${run}-1`, issuedOn: iso(-300), expiresOn: iso(65) }, PDF(1));
    const second = await m.addVehicleDocument(manager, id, { type: "INSURANCE", label: null, number: `POL-${run}-2`, issuedOn: iso(-5), expiresOn: iso(360) }, PDF(2));
    let list = await m.listVehicleDocuments(manager, id);
    expect(list.current.map((d) => d.id)).toEqual([second.id]);
    expect(list.history.map((d) => d.id)).toEqual([first.id]);
    // Both files are readable (history stays available) — only through their own vehicle.
    await expect(m.readVehicleDocument(accountant, id, first.id)).resolves.toBeTruthy();
    const other = await newVehicle(3);
    await expect(m.readVehicleDocument(manager, other, second.id)).rejects.toBeInstanceOf(m.NotFoundError);
    await expect(m.readVehicleDocument(librarian, id, second.id)).rejects.toBeInstanceOf(m.ForbiddenError);
    // A second OTHER document does not supersede the first (only typed documents are "one current").
    await m.addVehicleDocument(manager, id, { type: "OTHER", label: "Speed governor", number: null, issuedOn: iso(-10), expiresOn: null }, PDF(3));
    await m.addVehicleDocument(manager, id, { type: "OTHER", label: "First aid kit", number: null, issuedOn: iso(-10), expiresOn: null }, PDF(4));
    list = await m.listVehicleDocuments(manager, id);
    expect(list.current.filter((d) => d.type === "OTHER")).toHaveLength(2);
    // Remove the wrong upload → the previous insurance is current again; its file was retired.
    await m.removeVehicleDocument(manager, id, second.id);
    list = await m.listVehicleDocuments(manager, id);
    expect(list.current.find((d) => d.type === "INSURANCE")?.id).toBe(first.id);
    const audit = await m.prisma.auditLog.findMany({ where: { entityType: "VehicleDocument", entityId: { in: [first.id, second.id] } }, select: { after: true, before: true } });
    expect(audit.length).toBeGreaterThan(0);
    expect(JSON.stringify(audit)).not.toContain(`POL-${run}`);
  });

  it("vehicle status: out of service and back; retire and delete-if-unused", async () => {
    const id = await newVehicle(4);
    let v = await m.getVehicle(manager, id);
    await m.setVehicleStatus(manager, { id, version: v.version, status: "OUT_OF_SERVICE" });
    v = await m.getVehicle(manager, id);
    expect(v.status).toBe("OUT_OF_SERVICE");
    await m.setVehicleStatus(manager, { id, version: v.version, status: "RETIRED" });
    v = await m.getVehicle(manager, id);
    await m.removeVehicle(manager, { id, version: v.version });
    await expect(m.getVehicle(manager, id)).rejects.toBeInstanceOf(m.NotFoundError);
  });

  it("crew: external driver; licence masked for readers, full for managers; duplicate active licence refused; never audited", async () => {
    const c = own("transport_crew", await m.createCrew(manager, externalDriver(1)));
    crewIds.push(c.id);
    const asReader = (await m.listCrew(accountant)).find((x) => x.id === c.id)!;
    const asManager = (await m.listCrew(manager)).find((x) => x.id === c.id)!;
    expect(asManager.licence).toBe(licence(1));
    expect(asReader.licence).not.toBe(licence(1));
    expect(asReader.licence).toMatch(/•|\*/);
    await expect(m.createCrew(manager, { ...externalDriver(1), externalName: "Someone Else" })).rejects.toMatchObject({ name: "ValidationError" });
    const rows = await m.prisma.auditLog.findMany({ where: { entityType: "TransportCrew", entityId: c.id }, select: { before: true, after: true } });
    expect(rows.length).toBeGreaterThan(0);
    const text = JSON.stringify(rows);
    expect(text).not.toContain(licence(1));
    expect(text).not.toContain("Synthetic Driver");
    expect(text).not.toContain("95678");
  });

  it("crew: a staff member must be ACTIVE and NON_TEACHING (checked under lock)", async () => {
    await expect(m.createCrew(manager, { role: "CONDUCTOR", kind: "EMPLOYEE", employeeId: teachingEmployeeId, externalName: null, externalPhone: null, agency: null, licenceNo: null, licenceExpiresOn: null })).rejects.toMatchObject({ name: "ValidationError" });
    const c = own("transport_crew", await m.createCrew(manager, { role: "CONDUCTOR", kind: "EMPLOYEE", employeeId: crewEmployeeId, externalName: null, externalPhone: null, agency: null, licenceNo: null, licenceExpiresOn: null }));
    crewIds.push(c.id);
    const view = await m.getCrew(manager, c.id);
    expect(view).toMatchObject({ kind: "EMPLOYEE", employeeId: crewEmployeeId });
    // The same staff member can't be added twice.
    await expect(m.createCrew(manager, { role: "ATTENDANT", kind: "EMPLOYEE", employeeId: crewEmployeeId, externalName: null, externalPhone: null, agency: null, licenceNo: null, licenceExpiresOn: null })).rejects.toMatchObject({ name: "ValidationError" });
    // Review M-1: the record keeps its person — moving it to an external person is refused.
    await expect(m.updateCrew(manager, { id: c.id, version: view.version, role: "CONDUCTOR", kind: "EXTERNAL", employeeId: "", externalName: "Other Person", externalPhone: null, agency: null, licenceNo: null, licenceExpiresOn: null })).rejects.toMatchObject({ name: "ValidationError" });
  });

  it("crew licence scan: manager only; a changed licence number retires the scan (review M-1)", async () => {
    const c = own("transport_crew", await m.createCrew(manager, externalDriver(2)));
    crewIds.push(c.id);
    await expect(m.addCrewLicenceScan(accountant, c.id, PDF(5))).rejects.toBeInstanceOf(m.ForbiddenError);
    await m.addCrewLicenceScan(manager, c.id, PDF(5));
    let view = await m.getCrew(manager, c.id);
    expect(view.hasLicenceScan).toBe(true);
    await expect(m.readCrewLicenceScan(manager, c.id)).resolves.toBeTruthy();
    await expect(m.readCrewLicenceScan(accountant, c.id)).rejects.toBeInstanceOf(m.ForbiddenError);
    const fileId = (await m.prisma.transportCrew.findUniqueOrThrow({ where: { id: c.id }, select: { licenceFileId: true } })).licenceFileId!;
    // Same person, corrected licence number → the old scan no longer matches and is retired.
    await m.updateCrew(manager, { id: c.id, version: view.version, ...externalDriver(2), licenceNo: licence(3) });
    view = await m.getCrew(manager, c.id);
    expect(view.hasLicenceScan).toBe(false);
    expect((await m.prisma.storedFile.findUniqueOrThrow({ where: { id: fileId }, select: { deletedAt: true } })).deletedAt).not.toBeNull();
    await expect(m.readCrewLicenceScan(manager, c.id)).rejects.toBeInstanceOf(m.NotFoundError);
    // Deactivate / reactivate.
    await m.setCrewActive(manager, { id: c.id, version: view.version, isActive: false });
    expect((await m.getCrew(manager, c.id)).isActive).toBe(false);
  });

  it("dashboard: expired and expiring documents / licences at the thresholds; missing required documents (warn only)", async () => {
    const id = await newVehicle(5);
    await m.addVehicleDocument(manager, id, { type: "FITNESS", label: null, number: null, issuedOn: iso(-400), expiresOn: iso(-1) }, PDF(6));
    await m.addVehicleDocument(manager, id, { type: "PUC", label: null, number: null, issuedOn: iso(-170), expiresOn: iso(7) }, PDF(7));
    await m.addVehicleDocument(manager, id, { type: "RC", label: null, number: null, issuedOn: iso(-170), expiresOn: iso(200) }, PDF(8));
    const c = own("transport_crew", await m.createCrew(manager, { ...externalDriver(4), licenceExpiresOn: iso(3) }));
    crewIds.push(c.id);
    await m.updateTransportSettings(manager, { mandatoryDocTypes: ["INSURANCE", "RC"], alertDays: [30, 7, 0] });
    const d = await m.getTransportDashboard(accountant);
    const mine = d.expiring.filter((e) => e.ownerId === id || e.ownerId === c.id);
    expect(mine.find((e) => e.title === "FITNESS")).toMatchObject({ state: "EXPIRED", daysLeft: -1 });
    expect(mine.find((e) => e.title === "PUC")).toMatchObject({ state: "EXPIRING", daysLeft: 7 });
    expect(mine.find((e) => e.kind === "LICENCE")).toMatchObject({ state: "EXPIRING", daysLeft: 3 });
    expect(mine.find((e) => e.title === "RC")).toBeUndefined(); // 200 days: outside the 30-day window
    expect(d.missing.find((x) => x.vehicleId === id)?.types).toEqual(["INSURANCE"]);
    // Settings: readers can't change them.
    await expect(m.updateTransportSettings(accountant, { mandatoryDocTypes: [], alertDays: [30] })).rejects.toBeInstanceOf(m.ForbiddenError);
  });
});
