import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { integrationEnabled } from "../test-scope";
import { discoverIds, protectedCleanup, superAdminLocked } from "./run-cleanup";
import { ledgerClosureSteps } from "./run-closure";
import { prismaRunner, RunLedger } from "./run-ledger";

/**
 * Phase 7A-M3 — staff inbox + the daily transport alerts step against real Postgres (Test branch only, S-05 guard).
 * Acceptance (PHASE_7_PLAN §6): one alert per document per threshold, a re-run inserts nothing; portal accounts never
 * receive staff drafts; a user without transport.read doesn't see the row; recipients = staff holding transport.read
 * at ALL. Synthetic data; our notifications, vehicles, crew and users are removed in afterAll.
 */
const enabled = integrationEnabled();

const load = async () => ({
  ...(await import("@/lib/db")),
  ...(await import("@/lib/auth/session")),
  ...(await import("@/lib/storage/driver")),
  ...(await import("@/modules/identity/super-admin-guard")),
  ...(await import("@/modules/identity/permission-holders.tx")),
  ...(await import("@/modules/notifications/notifications.staff")),
  ...(await import("@/modules/transport/vehicles.service")),
  ...(await import("@/modules/transport/vehicle-documents.service")),
  ...(await import("@/modules/transport/crew.service")),
  ...(await import("@/modules/transport/transport-alerts.service")),
});
const m = enabled ? await load() : (null as unknown as Awaited<ReturnType<typeof load>>);

describe.skipIf(!enabled)("Transport 7A-M3 alerts + staff inbox (integration)", () => {
  const run = `ta${Date.now().toString(36)}`;
  /** Exact ids this run created (owner rule 2026-12-16): afterAll deletes only these and rows found through them. */
  let ledger: RunLedger | undefined;
  /** Records a row this run created and returns it. */
  const own = <T extends { id: string } | null | undefined>(table: string, row: T): T => {
    ledger!.record(table, row?.id);
    return row;
  };
  const tag = Math.random().toString(36).slice(2, 6).toUpperCase().replace(/[^A-Z0-9]/g, "Q");
  type Ctx = NonNullable<Awaited<ReturnType<typeof m.validateSessionToken>>>;
  let manager: Ctx, accountant: Ctx, librarian: Ctx;
  let managerId: string, accountantId: string, librarianId: string, portalUserId: string, guardianId: string;
  let vehicleId: string, docSoon: string, docLater: string, crewId: string;
  let renewedDoc = "none";
  const DAY = 86_400_000;
  const T0 = Date.now();
  const iso = (offsetDays: number) => new Date(T0 + offsetDays * DAY).toISOString().slice(0, 10);
  const ours = () => [`vehdoc:${docSoon}:`, `vehdoc:${docLater}:`, `crewlic:${crewId}:`];
  const keysOf = async (userId: string) =>
    (await m.prisma.notification.findMany({ where: { userId, OR: ours().map((p) => ({ dedupeKey: { startsWith: p } })) }, select: { dedupeKey: true }, orderBy: { dedupeKey: "asc" } })).map((n) => n.dedupeKey);

  async function user(suffix: string, roleKey: string, extra: { guardianId?: string } = {}) {
    const role = await m.prisma.role.findUniqueOrThrow({ where: { key: roleKey } });
    return own("user", await m.prisma.user.create({ data: { username: `${run}-${suffix}`, displayName: `Synthetic ${suffix}`, passwordHash: "x", ...extra, roles: { create: { roleId: role.id } } } }));
  }
  const ctxFor = async (id: string) => (await m.validateSessionToken((await m.createSession(id, { long: false })).token))!;

  beforeAll(async () => {
    await (await import("./catalog-setup")).ensureCatalog();
    ledger = await RunLedger.begin(prismaRunner(m.prisma), run, "transport-m3");
    m.setStorageDriverForTests(new m.MemoryDriver());
    const [tm, acc, lib] = await Promise.all([user("tm", "TRANSPORT_MANAGER"), user("acc", "ACCOUNTANT"), user("lib", "LIBRARIAN")]);
    // A portal (guardian) account that — wrongly — holds a transport role: it must still never be a recipient.
    guardianId = (await m.prisma.guardian.create({ data: { name: `Synthetic Guardian ${run}`, phone: "9567800001" } })).id;
    portalUserId = (await user("par", "TRANSPORT_MANAGER", { guardianId })).id;
    [managerId, accountantId, librarianId] = [tm.id, acc.id, lib.id];
    [manager, accountant, librarian] = await Promise.all([tm, acc, lib].map((u) => ctxFor(u.id)));
    vehicleId = (own("transport_vehicle", await m.createVehicle(manager, { registrationNo: `ZY${tag}2001`, label: `Bus ${run}`, kind: "BUS", seatingCapacity: 30, ownership: "OWNED", contractorName: null }))).id;
    const pdf = (n: number) => ({ bytes: new Uint8Array(Buffer.from(`%PDF-1.7\nsynthetic ${n}\n%%EOF`)), fileName: `d${n}.pdf` });
    docSoon = (await m.addVehicleDocument(manager, vehicleId, { type: "INSURANCE", label: null, number: `POL-${run}`, issuedOn: iso(-300), expiresOn: iso(5) }, pdf(1))).id;
    docLater = (await m.addVehicleDocument(manager, vehicleId, { type: "RC", label: null, number: null, issuedOn: iso(-300), expiresOn: iso(100) }, pdf(2))).id;
    crewId = (own("transport_crew", await m.createCrew(manager, { role: "DRIVER", kind: "EXTERNAL", employeeId: "", externalName: `Synthetic Driver ${run}`, externalPhone: null, agency: null, licenceNo: `DL${tag}2026000001`, licenceExpiresOn: iso(20) }))).id;
  }, 180_000);

  afterAll(async () => {
    const { prisma } = m;
    if (!prisma) return;
    try {
      if (!ledger) return; // beforeAll failed before anything was created
      const db = prismaRunner(prisma);
      // Alerts go to every transport.read holder on Test, not only this run's users. They are found by EXACT values built
      // from this run's own record ids — the alert link (vehicle / crew page) and the stage keys — and created after the run
      // started; never by prefix.
      const docIds = [docSoon, docLater, renewedDoc].filter((x) => x && x !== "none");
      const links = vehicleId ? [`/erp/transport/vehicles/${vehicleId}#documents`, `/erp/transport/vehicles/${vehicleId}`] : [];
      if (crewId) links.push(`/erp/transport/crew/${crewId}`);
      if (links.length) ledger.record("notification", ...(await discoverIds(db, ledger, "notification", [{ column: "link", in: links }])));
      const stages = [30, 7, 0];
      const markerKeys = [...docIds.flatMap((d) => stages.map((t) => `vehdoc:${d}:${t}`)), ...(crewId ? stages.map((t) => `crewlic:${crewId}:${iso(20)}:${t}`) : [])];
      if (markerKeys.length) ledger.record("staff_alert_marker", ...(await discoverIds(db, ledger, "staff_alert_marker", [{ column: "alert_key", in: markerKeys }])));
      // The narrow custom role this run created (exact key, created after the run started).
      ledger.record("role", ...(await discoverIds(db, ledger, "role", [{ column: "key", in: [`${run.toUpperCase()}_NARROW`] }])));
      // Exact ids only: the ledger's rows and the rows that hang off them (crew, vehicle documents and files, the guardian
      // created in this run, …). The run's users go under the Super Admin guard lock, as before.
      await protectedCleanup(db, ledger, (await ledgerClosureSteps(db, ledger, { locked: superAdminLocked(prisma, m.lockSuperAdminGuard) })).steps);
    } finally {
      m.setStorageDriverForTests(undefined);
      await prisma.$disconnect();
    }
  }, 120_000);

  it("recipients: staff accounts holding transport.read at ALL — never a portal account, never a non-holder", async () => {
    const ids = await m.permissionHolderIdsTx(m.prisma, "transport.read");
    expect(ids).toEqual(expect.arrayContaining([managerId, accountantId]));
    expect(ids).not.toContain(librarianId);
    expect(ids).not.toContain(portalUserId);
  });

  it("one alert per document / licence per threshold; a re-run inserts nothing; later thresholds alert again", async () => {
    await m.runTransportDailyAlerts(new Date(T0));
    expect(await keysOf(managerId)).toEqual([`crewlic:${crewId}:${iso(20)}:30`, `vehdoc:${docSoon}:7`]);
    expect(await keysOf(accountantId)).toEqual([`crewlic:${crewId}:${iso(20)}:30`, `vehdoc:${docSoon}:7`]);
    expect(await keysOf(librarianId)).toEqual([]);
    expect(await keysOf(portalUserId)).toEqual([]);
    // Same day again, and a few days later at the same thresholds: nothing new.
    await m.runTransportDailyAlerts(new Date(T0));
    await m.runTransportDailyAlerts(new Date(T0 + 3 * DAY));
    expect(await keysOf(managerId)).toHaveLength(2);
    // Expiry day of the insurance → the 0-day threshold alerts once more.
    await m.runTransportDailyAlerts(new Date(T0 + 5 * DAY));
    expect(await keysOf(managerId)).toEqual([`crewlic:${crewId}:${iso(20)}:30`, `vehdoc:${docSoon}:0`, `vehdoc:${docSoon}:7`]);
  });

  it("the inbox shows rows while permitted; text carries no document or licence number; open returns the ERP link", async () => {
    const list = await m.listStaffNotifications(accountant);
    const mine = list.filter((n) => n.title.includes(`Bus ${run}`) || n.title.includes(`Synthetic Driver ${run}`));
    expect(mine.length).toBeGreaterThanOrEqual(3);
    expect(JSON.stringify(mine)).not.toContain(`POL-${run}`);
    expect(JSON.stringify(mine)).not.toContain(`DL${tag}`);
    const before = await m.countStaffUnread(accountant);
    const target = mine.find((n) => n.title.includes(`Bus ${run}`))!;
    await expect(m.openStaffNotification(accountant, target.id)).resolves.toBe(`/erp/transport/vehicles/${vehicleId}#documents`);
    expect(await m.countStaffUnread(accountant)).toBe(before - 1);
    // Another user's row: NotFound.
    await expect(m.openStaffNotification(manager, target.id)).rejects.toMatchObject({ name: "NotFoundError" });
  });

  it("a user without transport.read never sees a transport row, even if one reached them; portal recipients are dropped", async () => {
    const created = await m.deliverStaff([
      { userId: librarianId, type: "transport.document_expiry", title: "x", body: "x", link: `/erp/transport/vehicles/${vehicleId}`, dedupeKey: `vehdoc:${docSoon}:30` },
      { userId: portalUserId, type: "transport.document_expiry", title: "x", body: "x", link: `/erp/transport/vehicles/${vehicleId}`, dedupeKey: `vehdoc:${docSoon}:30` },
      { userId: managerId, type: "transport.document_expiry", title: "x", body: "x", link: "/portal/inbox", dedupeKey: `vehdoc:${docSoon}:30` },
    ]);
    expect(created).toBe(1); // only the librarian's (a staff account); portal user and portal link dropped
    expect(await keysOf(portalUserId)).toEqual([]);
    expect((await m.listStaffNotifications(librarian)).some((n) => n.title === "x")).toBe(false);
    expect(await m.countStaffUnread(librarian)).toBe(0);
    const row = await m.prisma.notification.findFirstOrThrow({ where: { userId: librarianId, dedupeKey: `vehdoc:${docSoon}:30` }, select: { id: true } });
    await expect(m.openStaffNotification(librarian, row.id)).rejects.toMatchObject({ name: "NotFoundError" });
  });

  it("review 7A-M3 L4: a user who loses transport.read stops seeing the rows; a narrower custom grant is never a recipient; a pending password change sees nothing", async () => {
    // Lost permission: the accountant had transport.read (ALL) and received rows above; switch the role to LIBRARIAN.
    expect((await m.listStaffNotifications(accountant)).length).toBeGreaterThan(0);
    const lib = await m.prisma.role.findUniqueOrThrow({ where: { key: "LIBRARIAN" } });
    await m.prisma.userRole.deleteMany({ where: { userId: accountantId } });
    await m.prisma.userRole.create({ data: { userId: accountantId, roleId: lib.id } });
    const after = await ctxFor(accountantId);
    expect(await m.listStaffNotifications(after)).toEqual([]);
    expect(await m.countStaffUnread(after)).toBe(0);
    // A custom role holding transport.read only at ASSIGNED: not a recipient (and the inbox would hide the rows).
    const perm = await m.prisma.permission.findUniqueOrThrow({ where: { key: "transport.read" } });
    const narrow = own("role", await m.prisma.role.create({ data: { key: `${run.toUpperCase()}_NARROW`, name: `Synthetic narrow ${run}`, permissions: { create: { permissionId: perm.id, scope: "ASSIGNED" } } } }));
    const narrowUser = own("user", await m.prisma.user.create({ data: { username: `${run}-narrow`, displayName: "Synthetic narrow", passwordHash: "x", roles: { create: { roleId: narrow.id } } } }));
    expect(await m.permissionHolderIdsTx(m.prisma, "transport.read")).not.toContain(narrowUser.id);
    // Pending password change: no permissions → empty inbox, count 0, open refused.
    await m.prisma.user.update({ where: { id: managerId }, data: { mustChangePassword: true } });
    const pending = await ctxFor(managerId);
    expect(await m.listStaffNotifications(pending)).toEqual([]);
    expect(await m.countStaffUnread(pending)).toBe(0);
    const row = await m.prisma.notification.findFirstOrThrow({ where: { userId: managerId, dedupeKey: { startsWith: `vehdoc:${docSoon}:` } }, select: { id: true } });
    await expect(m.openStaffNotification(pending, row.id)).rejects.toMatchObject({ name: "NotFoundError" });
  });

  it("KI-115: a stage is not repeated after its notification rows are removed (90-day retention); concurrent runs don't duplicate; a renewal alerts again", async () => {
    const soonKeys = [`vehdoc:${docSoon}:0`, `vehdoc:${docSoon}:7`];
    expect((await m.prisma.staffAlertMarker.findMany({ where: { alertKey: { in: soonKeys } } })).length).toBe(2);
    // Simulate the retention delete of every notification row of our document (all recipients).
    // Exact keys: every alert stage (DEFAULT_ALERT_DAYS 30 / 7 / 0) of our document, for all recipients.
    await m.prisma.notification.deleteMany({ where: { dedupeKey: { in: [30, 7, 0].map((t) => `vehdoc:${docSoon}:${t}`) } } });
    const res = await m.runTransportDailyAlerts(new Date(T0 + 95 * DAY)); // long expired: threshold 0 again
    expect(res.alreadySent).toBeGreaterThanOrEqual(1);
    expect(await m.prisma.notification.count({ where: { dedupeKey: { startsWith: `vehdoc:${docSoon}:` } } })).toBe(0);
    // A renewal (new document id): the new cycle alerts — and two concurrent runs deliver it once per holder.
    const pdf = { bytes: new Uint8Array(Buffer.from("%PDF-1.7\nsynthetic renew\n%%EOF")), fileName: "r.pdf" };
    renewedDoc = (await m.addVehicleDocument(manager, vehicleId, { type: "INSURANCE", label: null, number: null, issuedOn: iso(90), expiresOn: iso(100) }, pdf)).id;
    await Promise.all([m.runTransportDailyAlerts(new Date(T0 + 95 * DAY)), m.runTransportDailyAlerts(new Date(T0 + 95 * DAY))]);
    const rows = await m.prisma.notification.findMany({ where: { dedupeKey: `vehdoc:${renewedDoc}:7` }, select: { userId: true } });
    const holders = await m.permissionHolderIdsTx(m.prisma, "transport.read");
    expect(rows.length).toBe(holders.length);
    expect(new Set(rows.map((r) => r.userId)).size).toBe(rows.length);
    expect(await m.prisma.staffAlertMarker.count({ where: { alertKey: `vehdoc:${renewedDoc}:7` } })).toBe(1);
  });
});
