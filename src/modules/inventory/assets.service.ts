import { audit } from "@/lib/audit";
import { prisma, type Tx } from "@/lib/db";
import { isUniqueViolation, isUniqueViolationOf } from "@/lib/db-errors";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "@/lib/errors";
import { todayInTimeZone } from "@/lib/format";
import { hasPermission, scopeFor, type AuthContext } from "@/lib/rbac/authorize";
import { formatSequence, nextSequence, sequenceKey } from "@/lib/sequence";
import { lockStaffForRecordsTx, staffLabelsTx } from "@/modules/hr/hr.tx";
import { certificateFormatProblem } from "@/modules/certificates/certificate-rules";
import { longestSessionNameTx, readAssetTagSettingsTx, writeAssetTagFormatTx } from "@/modules/settings/settings.service";
import { assertDisposalApprove, assertInventoryManage, assertInventoryRead, canApproveDisposals, canManageInventory } from "./inventory.policy";
import { ASSET_TAG_SEQUENCE, assetStatusProblem, canonicalAssetTag, disposalDecisionProblem, type AssetStatusName } from "./stock-rules";

/**
 * Phase 7D-M3 assets (O18, O19, §2.7): register (tag from lib/sequence `assetTag` LAST in the transaction, or a legacy
 * tag kept verbatim), move / custodian / status with append-only history, maintenance (next due → daily alert),
 * disposal maker-checker (proposed with inventory.manage, decided with inventory.approve by someone else — CHECK).
 * DISPOSED is final.
 */
const actorOf = (ctx: AuthContext) => ({ userId: ctx.userId, label: ctx.username, ipHash: ctx.ipHash, requestId: ctx.requestId });
const d = (s: string) => new Date(`${s}T00:00:00.000Z`);
const iso = (x: Date | null) => (x ? x.toISOString().slice(0, 10) : null);
const PAGE = 25;
/** The administrator override for a format already in use: settings.manage at ALL, never a portal account. */
const canManageSettings = (ctx: AuthContext) => !ctx.portal && hasPermission(ctx, "settings.manage") && scopeFor(ctx, "settings.manage") === "ALL";
const LIVE_DISPOSAL = { index: "asset_disposal_live_key", fields: ["assetId"] };

async function lockTimeout(tx: Tx) {
  await tx.$queryRaw`SELECT set_config('lock_timeout', '5s', true) AS lock_timeout`;
}

async function today(tx: Tx | typeof prisma) {
  return todayInTimeZone((await readAssetTagSettingsTx(tx)).timezone ?? undefined);
}

function notFuture(day: string | null, now: string, path: string) {
  if (day && day > now) throw new ValidationError("The date can't be in the future.", [{ path, message: "Not in the future." }]);
}

async function lockAssetTx(tx: Tx, id: string, version?: number) {
  const r = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM asset WHERE id = ${id} AND deleted_at IS NULL FOR UPDATE`;
  if (!r[0]) throw new NotFoundError("Asset not found.");
  const a = await tx.asset.findUniqueOrThrow({ where: { id }, select: { id: true, assetTag: true, status: true, locationId: true, custodianEmployeeId: true, version: true } });
  if (version !== undefined && a.version !== version) throw new ConflictError("This asset was changed by someone else. Reload and try again.");
  return a;
}

async function activeCustodian(tx: Tx, employeeId: string | null) {
  if (!employeeId) return;
  const e = await lockStaffForRecordsTx(tx, employeeId);
  if (!e || e.employmentStatus !== "ACTIVE") throw new ValidationError("Choose a current staff member.", [{ path: "custodianEmployeeId", message: "Not a current staff member." }]);
}

async function activeLocation(tx: Tx, locationId: string) {
  const l = await tx.inventoryLocation.findUnique({ where: { id: locationId }, select: { isActive: true } });
  if (!l?.isActive) throw new NotFoundError("Location not found.");
}

// ───────────────────────────── Tag format ─────────────────────────────

export async function getAssetTagFormat(ctx: AuthContext) {
  assertInventoryRead(ctx);
  const [s, count] = await Promise.all([readAssetTagSettingsTx(prisma), prisma.asset.count({ take: 1 })]);
  return { assetTag: s.assetTag, shortCode: s.shortCode, hasAssets: count > 0, canEdit: canManageInventory(ctx) && (count === 0 || canManageSettings(ctx)) };
}

/** inventory.manage before the first asset; then settings.manage only (KI-104 rule). Tokens as certificates. */
export async function updateAssetTagFormat(ctx: AuthContext, input: { assetTag: string }) {
  assertInventoryManage(ctx);
  await prisma.$transaction(async (tx) => {
    await lockTimeout(tx);
    const cur = await readAssetTagSettingsTx(tx, "update");
    const next = input.assetTag === "" ? null : input.assetTag;
    if (next === cur.assetTag) return;
    if ((await tx.asset.count({ take: 1 })) > 0 && !canManageSettings(ctx)) throw new ForbiddenError("Assets already have tags, so only the school administrator can change this format.");
    const problem = next === null ? null : certificateFormatProblem(next, { code: cur.shortCode, longestSession: await longestSessionNameTx(tx) });
    if (problem) throw new ValidationError(problem, [{ path: "assetTag", message: problem }]);
    if (next?.includes("{SESSION}")) throw new ValidationError("Asset tags can't use {SESSION} (assets outlive sessions).", [{ path: "assetTag", message: "No {SESSION}." }]);
    await writeAssetTagFormatTx(tx, ctx, next);
  });
}

// ───────────────────────────── Register ─────────────────────────────

export async function createAsset(
  ctx: AuthContext,
  input: {
    categoryId: string;
    name: string;
    makeModel: string | null;
    serialNo: string | null;
    purchasedOn: string | null;
    purchaseCost: string | null;
    vendorId: string | null;
    warrantyUntil: string | null;
    locationId: string;
    custodianEmployeeId: string | null;
    legacyTag: string | null;
  },
) {
  assertInventoryManage(ctx);
  let legacy: string | null = null;
  if (input.legacyTag !== null) {
    legacy = canonicalAssetTag(input.legacyTag);
    if (!legacy) throw new ValidationError("A tag uses letters, digits and / . _ - (up to 30).", [{ path: "legacyTag", message: "Invalid tag." }]);
  }
  try {
    return await prisma.$transaction(async (tx) => {
      await lockTimeout(tx);
      const now = await today(tx);
      notFuture(input.purchasedOn, now, "purchasedOn");
      const cat = await tx.inventoryCategory.findUnique({ where: { id: input.categoryId }, select: { kind: true, isActive: true } });
      if (!cat?.isActive) throw new NotFoundError("Category not found.");
      if (cat.kind !== "ASSET") throw new ValidationError("Choose an asset category.", [{ path: "categoryId", message: "Not an asset category." }]);
      await activeLocation(tx, input.locationId);
      if (input.vendorId && !(await tx.inventoryVendor.count({ where: { id: input.vendorId, isActive: true } }))) throw new NotFoundError("Vendor not found.");
      await activeCustodian(tx, input.custodianEmployeeId);
      // Lock order §2.7: the tag sequence LAST.
      let assetTag = legacy;
      if (!assetTag) {
        const s = await readAssetTagSettingsTx(tx, "share");
        if (!s.assetTag) throw new ValidationError("Set the asset tag format first (Inventory → Assets → Tag format), or enter the existing tag.", [{ path: "legacyTag", message: "No tag format." }]);
        if (s.assetTag.includes("{CODE}") && !s.shortCode) throw new ValidationError("The tag format uses {CODE}, but the school's short code isn't set.");
        const tokens = { code: s.shortCode ?? undefined, year: Number(now.slice(0, 4)) };
        assetTag = formatSequence(s.assetTag, await nextSequence(tx, sequenceKey(ASSET_TAG_SEQUENCE, s.assetTag, tokens)), tokens);
      }
      const a = await tx.asset.create({
        data: {
          assetTag,
          categoryId: input.categoryId,
          name: input.name,
          makeModel: input.makeModel,
          serialNo: input.serialNo,
          purchasedOn: input.purchasedOn ? d(input.purchasedOn) : null,
          purchaseCost: input.purchaseCost,
          vendorId: input.vendorId,
          warrantyUntil: input.warrantyUntil ? d(input.warrantyUntil) : null,
          locationId: input.locationId,
          custodianEmployeeId: input.custodianEmployeeId,
          status: input.custodianEmployeeId ? "IN_USE" : "IN_STORE",
        },
        select: { id: true, assetTag: true, status: true },
      });
      await tx.assetEvent.create({ data: { assetId: a.id, kind: "CREATED", toLocationId: input.locationId, toCustodianId: input.custodianEmployeeId, toStatus: a.status, occurredOn: d(now), actorId: ctx.userId } });
      await audit(tx, actorOf(ctx), { action: "inventory.asset.create", entityType: "Asset", entityId: a.id, after: { assetTag, name: input.name, legacy: legacy !== null, locationId: input.locationId } });
      return { id: a.id, assetTag: a.assetTag };
    });
  } catch (e) {
    if (isUniqueViolation(e, "assetTag")) throw new ConflictError(legacy ? "That tag is already used by another asset." : "The next tag is already used (a legacy tag took it). Ask the administrator to move the counter on.");
    throw e;
  }
}

/** Move to a location and / or change the custodian ("" = none). History row per change. */
export async function moveAsset(ctx: AuthContext, input: { id: string; version: number; locationId: string; custodianEmployeeId: string | null; occurredOn: string; note: string | null }) {
  assertInventoryManage(ctx);
  await prisma.$transaction(async (tx) => {
    await lockTimeout(tx);
    const a = await lockAssetTx(tx, input.id, input.version);
    if (a.status === "DISPOSED") throw new ConflictError("A disposed asset can't be moved.");
    notFuture(input.occurredOn, await today(tx), "occurredOn");
    const moved = a.locationId !== input.locationId;
    const handed = a.custodianEmployeeId !== input.custodianEmployeeId;
    if (!moved && !handed) throw new ConflictError("Nothing changed.");
    if (moved) await activeLocation(tx, input.locationId);
    if (handed) await activeCustodian(tx, input.custodianEmployeeId);
    await tx.asset.update({ where: { id: a.id }, data: { locationId: input.locationId, custodianEmployeeId: input.custodianEmployeeId, version: { increment: 1 } } });
    await tx.assetEvent.create({
      data: {
        assetId: a.id,
        kind: moved ? "MOVED" : "CUSTODIAN",
        fromLocationId: moved ? a.locationId : null,
        toLocationId: moved ? input.locationId : null,
        fromCustodianId: handed ? a.custodianEmployeeId : null,
        toCustodianId: handed ? input.custodianEmployeeId : null,
        occurredOn: d(input.occurredOn),
        actorId: ctx.userId,
        note: input.note,
      },
    });
    await audit(tx, actorOf(ctx), { action: "inventory.asset.move", entityType: "Asset", entityId: a.id, before: { locationId: a.locationId, custodianEmployeeId: a.custodianEmployeeId }, after: { locationId: input.locationId, custodianEmployeeId: input.custodianEmployeeId } });
  });
}

export async function setAssetStatus(ctx: AuthContext, input: { id: string; version: number; status: Exclude<AssetStatusName, "DISPOSED">; occurredOn: string; note: string | null }) {
  assertInventoryManage(ctx);
  await prisma.$transaction(async (tx) => {
    await lockTimeout(tx);
    const a = await lockAssetTx(tx, input.id, input.version);
    const p = assetStatusProblem(a.status, input.status);
    if (p) throw new ConflictError(p);
    notFuture(input.occurredOn, await today(tx), "occurredOn");
    await tx.asset.update({ where: { id: a.id }, data: { status: input.status, version: { increment: 1 } } });
    await tx.assetEvent.create({ data: { assetId: a.id, kind: "STATUS", fromStatus: a.status, toStatus: input.status, occurredOn: d(input.occurredOn), actorId: ctx.userId, note: input.note } });
    await audit(tx, actorOf(ctx), { action: "inventory.asset.status", entityType: "Asset", entityId: a.id, before: { status: a.status }, after: { status: input.status } });
  });
}

// ───────────────────────────── Maintenance ─────────────────────────────

export async function openMaintenance(
  ctx: AuthContext,
  input: { assetId: string; kind: "REPAIR" | "SERVICE" | "AMC" | "INSPECTION"; openedOn: string; vendorId: string | null; cost: string | null; description: string; nextDueOn: string | null },
) {
  assertInventoryManage(ctx);
  return prisma.$transaction(async (tx) => {
    await lockTimeout(tx);
    const a = await lockAssetTx(tx, input.assetId);
    if (a.status === "DISPOSED") throw new ConflictError("A disposed asset can't be maintained.");
    notFuture(input.openedOn, await today(tx), "openedOn");
    if (input.vendorId && !(await tx.inventoryVendor.count({ where: { id: input.vendorId, isActive: true } }))) throw new NotFoundError("Vendor not found.");
    // The new work takes over the asset's schedule: earlier "next due" dates stop counting as due.
    await tx.assetMaintenance.updateMany({ where: { assetId: a.id, nextDueOn: { not: null } }, data: { nextDueOn: null, version: { increment: 1 } } });
    const m = await tx.assetMaintenance.create({
      data: { assetId: a.id, kind: input.kind, openedOn: d(input.openedOn), vendorId: input.vendorId, cost: input.cost, description: input.description, nextDueOn: input.nextDueOn ? d(input.nextDueOn) : null, actorId: ctx.userId },
      select: { id: true },
    });
    await audit(tx, actorOf(ctx), { action: "inventory.maintenance.open", entityType: "AssetMaintenance", entityId: m.id, after: { assetId: a.id, kind: input.kind, cost: input.cost, nextDueOn: input.nextDueOn } });
    return m;
  });
}

export async function closeMaintenance(ctx: AuthContext, input: { id: string; version: number; closedOn: string; cost: string | null; nextDueOn: string | null }) {
  assertInventoryManage(ctx);
  await prisma.$transaction(async (tx) => {
    await lockTimeout(tx);
    const m0 = await tx.assetMaintenance.findUnique({ where: { id: input.id }, select: { assetId: true } });
    if (!m0) throw new NotFoundError("Maintenance record not found.");
    await lockAssetTx(tx, m0.assetId); // §2.7: asset row → child row
    const m = await tx.assetMaintenance.findUniqueOrThrow({ where: { id: input.id }, select: { status: true, version: true, openedOn: true, cost: true } });
    if (m.version !== input.version) throw new ConflictError("This record was changed by someone else. Reload and try again.");
    if (m.status !== "OPEN") throw new ConflictError("This record is already closed.");
    notFuture(input.closedOn, await today(tx), "closedOn");
    if (input.closedOn < iso(m.openedOn)!) throw new ValidationError("It can't close before it opened.", [{ path: "closedOn", message: "Before the opening date." }]);
    await tx.assetMaintenance.update({ where: { id: input.id }, data: { status: "CLOSED", closedOn: d(input.closedOn), cost: input.cost ?? m.cost, nextDueOn: input.nextDueOn ? d(input.nextDueOn) : null, version: { increment: 1 } } });
    await audit(tx, actorOf(ctx), { action: "inventory.maintenance.close", entityType: "AssetMaintenance", entityId: input.id, after: { closedOn: input.closedOn, cost: input.cost, nextDueOn: input.nextDueOn } });
  });
}

/** Maintenance due on or before `withinDays` from today (closed or open records with a next-due date). */
export async function maintenanceDueCountTx(db: Tx | typeof prisma, onOrBefore: string): Promise<number> {
  return db.assetMaintenance.count({ where: { nextDueOn: { lte: d(onOrBefore) }, asset: { deletedAt: null, status: { not: "DISPOSED" } } } });
}

// ───────────────────────────── Disposal (maker-checker) ─────────────────────────────

export async function proposeDisposal(ctx: AuthContext, input: { assetId: string; method: "SOLD" | "SCRAPPED" | "DONATED" | "LOST" | "RETURNED"; reason: string; amountRecovered: string | null }) {
  assertInventoryManage(ctx);
  try {
    return await prisma.$transaction(async (tx) => {
      await lockTimeout(tx);
      const a = await lockAssetTx(tx, input.assetId);
      if (a.status === "DISPOSED") throw new ConflictError("This asset is already disposed.");
      const p = await tx.assetDisposal.create({ data: { assetId: a.id, method: input.method, reason: input.reason, amountRecovered: input.amountRecovered, proposedById: ctx.userId }, select: { id: true } });
      await audit(tx, actorOf(ctx), { action: "inventory.disposal.propose", entityType: "AssetDisposal", entityId: p.id, after: { assetId: a.id, assetTag: a.assetTag, method: input.method, reason: input.reason, amountRecovered: input.amountRecovered } });
      return p;
    });
  } catch (e) {
    if (isUniqueViolationOf(e, LIVE_DISPOSAL)) throw new ConflictError("A disposal is already proposed for this asset.");
    throw e;
  }
}

/** Lock order §2.7: disposal row → asset row → DISPOSED. The decider is never the proposer (Super Admin included). */
export async function decideDisposal(ctx: AuthContext, input: { id: string; version: number; decision: "APPROVE" | "REJECT"; note: string | null }) {
  assertDisposalApprove(ctx);
  await prisma.$transaction(async (tx) => {
    await lockTimeout(tx);
    const r = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM asset_disposal WHERE id = ${input.id} FOR UPDATE`;
    if (!r[0]) throw new NotFoundError("Disposal not found.");
    const p = await tx.assetDisposal.findUniqueOrThrow({ where: { id: input.id }, select: { assetId: true, status: true, version: true, proposedById: true, method: true } });
    if (p.version !== input.version) throw new ConflictError("This proposal was changed by someone else. Reload and try again.");
    if (p.status !== "PROPOSED") throw new ConflictError("This proposal has already been decided.");
    const mc = disposalDecisionProblem(p.proposedById, ctx.userId);
    if (mc) throw new ForbiddenError(mc);
    const a = await lockAssetTx(tx, p.assetId);
    const now = await today(tx);
    await tx.assetDisposal.update({ where: { id: input.id }, data: { status: input.decision === "APPROVE" ? "APPROVED" : "REJECTED", decidedById: ctx.userId, decidedAt: new Date(), decisionNote: input.note, version: { increment: 1 } } });
    if (input.decision === "APPROVE") {
      if (a.status === "DISPOSED") throw new ConflictError("This asset is already disposed.");
      await tx.asset.update({ where: { id: a.id }, data: { status: "DISPOSED", custodianEmployeeId: null, version: { increment: 1 } } });
      await tx.assetEvent.create({ data: { assetId: a.id, kind: "STATUS", fromStatus: a.status, toStatus: "DISPOSED", fromCustodianId: a.custodianEmployeeId, occurredOn: d(now), actorId: ctx.userId, note: `Disposal approved (${p.method.toLowerCase()})` } });
    }
    await audit(tx, actorOf(ctx), { action: `inventory.disposal.${input.decision === "APPROVE" ? "approve" : "reject"}`, entityType: "AssetDisposal", entityId: input.id, after: { assetId: a.id, note: input.note } });
  });
}

// ───────────────────────────── Reads ─────────────────────────────

export async function listAssets(ctx: AuthContext, filter: { q: string; status: "" | AssetStatusName; page: number }) {
  assertInventoryRead(ctx);
  const q = filter.q.trim();
  const where = {
    deletedAt: null,
    ...(filter.status ? { status: filter.status } : {}),
    ...(q ? { OR: [{ assetTag: { equals: q.toUpperCase() } }, { name: { contains: q, mode: "insensitive" as const } }, { serialNo: { equals: q } }] } : {}),
  };
  const [total, rows] = await Promise.all([
    prisma.asset.count({ where }),
    prisma.asset.findMany({
      where,
      orderBy: { assetTag: "asc" },
      skip: (filter.page - 1) * PAGE,
      take: PAGE,
      select: { id: true, assetTag: true, name: true, status: true, custodianEmployeeId: true, category: { select: { name: true } }, location: { select: { name: true } } },
    }),
  ]);
  const staff = await staffLabelsTx(prisma, [...new Set(rows.map((r) => r.custodianEmployeeId).filter((x): x is string => !!x))]);
  return {
    total,
    page: filter.page,
    pageSize: PAGE,
    rows: rows.map((r) => ({ id: r.id, assetTag: r.assetTag, name: r.name, status: r.status, category: r.category.name, location: r.location.name, custodian: r.custodianEmployeeId ? (staff.get(r.custodianEmployeeId)?.fullName ?? "Staff") : null })),
  };
}

export async function getAsset(ctx: AuthContext, id: string) {
  assertInventoryRead(ctx);
  const a = await prisma.asset.findFirst({
    where: { id, deletedAt: null },
    select: {
      id: true,
      assetTag: true,
      name: true,
      makeModel: true,
      serialNo: true,
      purchasedOn: true,
      purchaseCost: true,
      warrantyUntil: true,
      status: true,
      condition: true,
      version: true,
      locationId: true,
      custodianEmployeeId: true,
      category: { select: { name: true } },
      vendor: { select: { name: true } },
      location: { select: { name: true } },
      events: { orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 100, select: { id: true, kind: true, occurredOn: true, note: true, fromStatus: true, toStatus: true, fromLocation: { select: { name: true } }, toLocation: { select: { name: true } }, fromCustodianId: true, toCustodianId: true } },
      maintenance: { orderBy: [{ openedOn: "desc" }, { id: "desc" }], take: 50, select: { id: true, kind: true, openedOn: true, closedOn: true, cost: true, description: true, nextDueOn: true, status: true, version: true, vendor: { select: { name: true } } } },
      disposals: { orderBy: { proposedAt: "desc" }, take: 20, select: { id: true, method: true, reason: true, amountRecovered: true, status: true, proposedById: true, proposedAt: true, decidedAt: true, decisionNote: true, version: true } },
    },
  });
  if (!a) throw new NotFoundError("Asset not found.");
  const ids = new Set<string>();
  if (a.custodianEmployeeId) ids.add(a.custodianEmployeeId);
  for (const e of a.events) for (const x of [e.fromCustodianId, e.toCustodianId]) if (x) ids.add(x);
  const staff = await staffLabelsTx(prisma, [...ids]);
  const name = (x: string | null) => (x ? (staff.get(x)?.fullName ?? "Staff") : null);
  const manage = canManageInventory(ctx);
  return {
    id: a.id,
    assetTag: a.assetTag,
    name: a.name,
    makeModel: a.makeModel,
    serialNo: a.serialNo,
    purchasedOn: iso(a.purchasedOn),
    purchaseCost: a.purchaseCost?.toString() ?? null,
    warrantyUntil: iso(a.warrantyUntil),
    status: a.status,
    version: a.version,
    category: a.category.name,
    vendor: a.vendor?.name ?? null,
    locationId: a.locationId,
    location: a.location.name,
    custodianEmployeeId: a.custodianEmployeeId,
    custodian: name(a.custodianEmployeeId),
    events: a.events.map((e) => ({ id: e.id, kind: e.kind, occurredOn: iso(e.occurredOn)!, note: e.note, fromStatus: e.fromStatus, toStatus: e.toStatus, fromLocation: e.fromLocation?.name ?? null, toLocation: e.toLocation?.name ?? null, fromCustodian: name(e.fromCustodianId), toCustodian: name(e.toCustodianId) })),
    maintenance: a.maintenance.map((m) => ({ id: m.id, kind: m.kind, openedOn: iso(m.openedOn)!, closedOn: iso(m.closedOn), cost: m.cost?.toString() ?? null, description: m.description, nextDueOn: iso(m.nextDueOn), status: m.status, version: m.version, vendor: m.vendor?.name ?? null })),
    disposals: a.disposals.map((p) => ({
      id: p.id,
      method: p.method,
      reason: p.reason,
      amountRecovered: p.amountRecovered?.toString() ?? null,
      status: p.status,
      proposedAt: p.proposedAt,
      decidedAt: p.decidedAt,
      decisionNote: p.decisionNote,
      version: p.version,
      proposedByMe: p.proposedById === ctx.userId,
      canDecide: p.status === "PROPOSED" && canApproveDisposals(ctx) && p.proposedById !== ctx.userId,
    })),
    canManage: manage && a.status !== "DISPOSED",
    canPropose: manage && a.status !== "DISPOSED" && !a.disposals.some((p) => p.status === "PROPOSED"),
  };
}

/** Pending disposals for the approver's queue. */
export async function listPendingDisposals(ctx: AuthContext) {
  assertInventoryRead(ctx);
  const rows = await prisma.assetDisposal.findMany({
    where: { status: "PROPOSED" },
    orderBy: { proposedAt: "asc" },
    take: 100,
    select: { id: true, method: true, reason: true, amountRecovered: true, proposedAt: true, proposedById: true, version: true, asset: { select: { id: true, assetTag: true, name: true } } },
  });
  return rows.map((r) => ({ id: r.id, method: r.method, reason: r.reason, amountRecovered: r.amountRecovered?.toString() ?? null, proposedAt: r.proposedAt, version: r.version, asset: r.asset, canDecide: canApproveDisposals(ctx) && r.proposedById !== ctx.userId }));
}

export async function listMaintenanceDue(ctx: AuthContext, withinDays = 30) {
  assertInventoryRead(ctx);
  const now = await today(prisma);
  const limit = new Date(d(now).getTime() + withinDays * 86_400_000).toISOString().slice(0, 10);
  const rows = await prisma.assetMaintenance.findMany({
    where: { nextDueOn: { lte: d(limit) }, asset: { deletedAt: null, status: { not: "DISPOSED" } } },
    orderBy: { nextDueOn: "asc" },
    take: 200,
    select: { id: true, kind: true, nextDueOn: true, asset: { select: { id: true, assetTag: true, name: true } } },
  });
  return { today: now, rows: rows.map((r) => ({ id: r.id, kind: r.kind, nextDueOn: iso(r.nextDueOn)!, overdue: iso(r.nextDueOn)! < now, asset: r.asset })) };
}
