import { prisma, type Tx } from "@/lib/db";
import { auditMany, type AuditActor, type AuditEntry } from "@/lib/audit";
import { toCsv } from "@/lib/csv";
import { isTransactionBusy, isUniqueViolation } from "@/lib/db-errors";
import { ConflictError, ServiceBusyError, ValidationError } from "@/lib/errors";
import { todayInTimeZone } from "@/lib/format";
import { newRowId } from "@/lib/ids";
import { tableDigest } from "@/lib/import/flow";
import { readTable, toXlsx } from "@/lib/import/tabular";
import type { AuthContext } from "@/lib/rbac/authorize";
import { ensureSequenceAtLeast, LEGACY_SEQ_MAX, legacyKeys, legacySequenceOf, nextSequenceBlock, sequenceKey, formatSequence } from "@/lib/sequence";
import { currentStaffByCodesTx } from "@/modules/hr/hr.tx";
import { readAssetTagSettingsTx, readEventContextTx } from "@/modules/settings/settings.service";
import { assertInventoryManage } from "./inventory.policy";
import {
  ASSET_IMPORT_EXAMPLE,
  ASSET_IMPORT_HEADER,
  assetImportLookups,
  OPENING_REFERENCE,
  OPENING_STOCK_EXAMPLE,
  OPENING_STOCK_HEADER,
  planAssetImport,
  planOpeningStock,
  serialKeyOf,
  type AssetPlan,
  type OpeningPlan,
} from "./inventory-import.rules";
import { ASSET_TAG_SEQUENCE, lockOrder, nameKey } from "./stock-rules";

/**
 * Phase 7F-M3 — go-live inventory imports (O31, ADR-056): opening stock and the asset register. Gate: `inventory.manage`
 * at ALL, never portal (the same as one receipt / one asset). In memory (≤ 500 rows); preview writes nothing; confirm
 * re-reads the SAME file (digest compared) and re-plans inside one transaction.
 * Locks — opening stock: import advisory lock → items FOR SHARE (id order) → stock rows FOR UPDATE in (item, location)
 * order (the stock-movement order, §2.7). Asset register: import advisory lock → custodians FOR SHARE → tag settings
 * FOR SHARE → sequences LAST. Bulk writes with app-side ids; audit one entry per row (ids, numbers, no personal data).
 */
const STOCK_LOCK = "school_erp.inventory.opening_import";
const ASSET_LOCK = "school_erp.inventory.asset_import";
const actorOf = (ctx: AuthContext): AuditActor => ({ userId: ctx.userId, label: ctx.username, ipHash: ctx.ipHash, requestId: ctx.requestId });
const day = (v: string) => new Date(`${v}T00:00:00.000Z`);
const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

export type InventoryImportKind = "opening" | "assets";

export async function inventoryImportTemplate(ctx: AuthContext, kind: InventoryImportKind, format: "csv" | "xlsx") {
  assertInventoryManage(ctx);
  const [header, example, sheet] = kind === "opening" ? [OPENING_STOCK_HEADER, OPENING_STOCK_EXAMPLE, "Opening stock"] : [ASSET_IMPORT_HEADER, ASSET_IMPORT_EXAMPLE, "Assets"];
  const body = format === "csv" ? new TextEncoder().encode(toCsv([...header], [[...example]])) : await toXlsx(sheet, header, [[...example]]);
  return { body, fileName: `inventory-${kind === "opening" ? "opening-stock" : "asset-register"}-template.${format}`, contentType: format === "csv" ? "text/csv; charset=utf-8" : XLSX };
}

async function lockTimeout(tx: Tx) {
  await tx.$queryRaw`SELECT set_config('lock_timeout', '5s', true) AS lock_timeout`;
}
const busy = (e: unknown): never => {
  if (isTransactionBusy(e)) throw new ServiceBusyError();
  throw e;
};

// ─── Opening stock ────────────────────────────────────────────────────────────────────────────────────────────────

async function planOpening(db: Tx | typeof prisma, rows: string[][]): Promise<OpeningPlan> {
  const [items, locations] = await Promise.all([
    db.inventoryItem.findMany({ where: { deletedAt: null, category: { isActive: true } }, take: 5000, select: { id: true, nameKey: true } }),
    db.inventoryLocation.findMany({ take: 1000, select: { id: true, nameKey: true, isActive: true } }),
  ]);
  const opened = await db.inventoryMovement.findMany({ where: { kind: "RECEIPT", reference: OPENING_REFERENCE }, distinct: ["itemId", "locationId"], take: 20_000, select: { itemId: true, locationId: true } });
  return planOpeningStock(rows, {
    items: items.map((i) => ({ ...i, isActive: true })),
    locations,
    alreadyOpened: new Set(opened.map((o) => `${o.itemId}|${o.locationId}`)),
  });
}

export async function previewOpeningStock(ctx: AuthContext, file: { bytes: Uint8Array; fileName: string }) {
  assertInventoryManage(ctx);
  const { format, rows } = await readTable(file.bytes, file.fileName);
  const plan = await planOpening(prisma, rows);
  return { format, plan: { fileProblem: plan.fileProblem, problems: plan.problems, counts: plan.counts }, digest: tableDigest(rows), canConfirm: plan.fileProblem === null && plan.problems.length === 0 && plan.lines.length > 0 };
}

/** Opening receipts: one RECEIPT movement per (item, location) with OPENING_REFERENCE, on-hand raised by the count. */
export async function confirmOpeningStock(ctx: AuthContext, file: { digest: string; bytes: Uint8Array; fileName: string }) {
  assertInventoryManage(ctx);
  const { rows } = await readTable(file.bytes, file.fileName);
  if (tableDigest(rows) !== file.digest) throw new ConflictError("This is not the file you checked. Check it again before importing.");
  try {
    return await prisma.$transaction(
      async (tx) => {
        await lockTimeout(tx);
        await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtext(${STOCK_LOCK}))`;
        const plan = await planOpening(tx, rows);
        if (plan.fileProblem) throw new ValidationError(plan.fileProblem);
        if (plan.problems.length) throw new ConflictError(`The file has ${plan.problems.length} problem row(s) now. Check the file again.`);
        if (plan.lines.length === 0) throw new ConflictError("Every row already has its opening stock. Nothing to import.");
        // Same order as every stock movement (§2.7): items FOR SHARE, then stock rows FOR UPDATE in (item, location) order.
        const itemIds = [...new Set(plan.lines.map((l) => l.itemId))].sort();
        const live = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM inventory_item WHERE id = ANY(${itemIds}::text[]) AND deleted_at IS NULL ORDER BY id FOR SHARE`;
        if (live.length !== itemIds.length) throw new ConflictError("An item was removed while importing. Check the file again.");
        const keys = lockOrder(plan.lines);
        const ki = keys.map((k) => k.itemId);
        const kl = keys.map((k) => k.locationId);
        await tx.$executeRaw`INSERT INTO inventory_stock (item_id, location_id, quantity, version, updated_at) SELECT i, l, 0, 1, now() FROM unnest(${ki}::text[], ${kl}::text[]) AS t(i, l) ON CONFLICT DO NOTHING`;
        const locked = await tx.$queryRaw<{ item_id: string; location_id: string; quantity: number }[]>`
          SELECT s.item_id, s.location_id, s.quantity FROM inventory_stock s
            JOIN unnest(${ki}::text[], ${kl}::text[]) AS t(i, l) ON s.item_id = t.i AND s.location_id = t.l
           ORDER BY s.item_id, s.location_id FOR UPDATE OF s`;
        const onHand = new Map(locked.map((r) => [`${r.item_id}|${r.location_id}`, r.quantity]));
        const today = todayInTimeZone((await readEventContextTx(tx)).timezone);
        const ids = plan.lines.map(() => newRowId());
        const next = plan.lines.map((l) => (onHand.get(`${l.itemId}|${l.locationId}`) ?? 0) + l.quantity);
        await tx.inventoryMovement.createMany({
          data: plan.lines.map((l, i) => ({ id: ids[i]!, itemId: l.itemId, locationId: l.locationId, kind: "RECEIPT" as const, quantity: l.quantity, balanceAfter: next[i]!, reference: OPENING_REFERENCE, occurredOn: day(today), actorId: ctx.userId })),
        });
        const qi = plan.lines.map((l) => l.itemId);
        const ql = plan.lines.map((l) => l.locationId);
        await tx.$executeRaw`
          UPDATE inventory_stock s SET quantity = t.q, version = s.version + 1, updated_at = now()
            FROM unnest(${qi}::text[], ${ql}::text[], ${next}::int[]) AS t(i, l, q)
           WHERE s.item_id = t.i AND s.location_id = t.l`;
        const entries: AuditEntry[] = plan.lines.map((l, i) => ({ action: "inventory.stock.opening", entityType: "InventoryItem", entityId: l.itemId, after: { locationId: l.locationId, quantity: l.quantity, balanceAfter: next[i], movementId: ids[i], source: "import" } }));
        entries.push({ action: "inventory.opening_import", entityType: "InventoryItem", entityId: "import", after: { rows: plan.counts.rows, lines: plan.lines.length, skipped: plan.counts.skipped, units: plan.counts.units } });
        await auditMany(tx, actorOf(ctx), entries);
        return plan.counts;
      },
      { timeout: 60_000, maxWait: 10_000 },
    );
  } catch (e) {
    return busy(e);
  }
}

// ─── Asset register ───────────────────────────────────────────────────────────────────────────────────────────────

async function planAssets(db: Tx | typeof prisma, rows: string[][], lockCustodians: boolean): Promise<{ plan: AssetPlan; custodians: Map<string, string>; tagFormat: string | null; shortCode: string | null; today: string }> {
  const look = assetImportLookups(rows);
  // createAsset's order: custodians (employee rows) FOR SHARE before the tag settings FOR SHARE, sequences last.
  const custodians = await currentStaffByCodesTx(db, look.custodianCodes, lockCustodians);
  const settings = await readAssetTagSettingsTx(db, lockCustodians ? "share" : "none");
  const [categories, locations, vendors, existing] = await Promise.all([
    db.inventoryCategory.findMany({ take: 500, select: { id: true, nameKey: true, isActive: true, kind: true } }),
    db.inventoryLocation.findMany({ take: 1000, select: { id: true, nameKey: true, isActive: true } }),
    db.inventoryVendor.findMany({ take: 1000, select: { id: true, nameKey: true, isActive: true } }),
    look.tags.length || look.serialKeys.length
      ? db.asset.findMany({
          // Tags: removed assets too (the unique index covers them). Serial numbers: live assets only.
          // Review 7F-M3 L2: only the file's own tags and serials (case-insensitive; a re-run of the same file matches exactly). ≤ 500 rows → ≤ 1,000 matches typically; the cap below is checked, never silent.
          where: { OR: [{ assetTag: { in: look.tags } }, { deletedAt: null, OR: look.serialRaw.map((v) => ({ serialNo: { equals: v, mode: "insensitive" as const } })) }] },
          take: 5_000,
          select: { assetTag: true, categoryId: true, name: true, serialNo: true, deletedAt: true },
        })
      : Promise.resolve([]),
  ]);
  if (existing.length >= 5_000) throw new ConflictError("Too many existing assets match this file's tags and serial numbers. Split the file and try again.");
  const wanted = new Set(look.serialKeys);
  const today = todayInTimeZone(settings.timezone ?? undefined);
  const plan = planAssetImport(rows, {
    categories,
    locations,
    vendors,
    custodians: new Set(custodians.keys()),
    existing: existing
      .filter((a) => look.tags.includes(a.assetTag) || (a.deletedAt === null && a.serialNo && wanted.has(serialKeyOf(a.serialNo))))
      .map((a) => ({ assetTag: a.assetTag, categoryId: a.categoryId, nameKey: nameKey(a.name), serialKey: a.deletedAt === null && a.serialNo ? serialKeyOf(a.serialNo) : null })),
    hasTagFormat: settings.assetTag !== null && (!settings.assetTag.includes("{CODE}") || settings.shortCode !== null),
    today,
  });
  // A legacy tag of the current format with a huge serial would push the counter out of range (review 7F-M2 M1).
  if (settings.assetTag) {
    const tooBig = new Set(plan.assets.filter((a) => a.assetTag && (legacySequenceOf(a.assetTag, settings.assetTag!, settings.shortCode)?.seq ?? 0) > LEGACY_SEQ_MAX).map((a) => a.row));
    if (tooBig.size) {
      const assets = plan.assets.filter((a) => !tooBig.has(a.row));
      plan.problems.push(...[...tooBig].map((row) => ({ row, message: `This tag looks like one the ERP generates, with a serial above ${LEGACY_SEQ_MAX.toLocaleString("en-IN")}. Check it for a typo.` })));
      plan.problems.sort((a, b) => a.row - b.row);
      Object.assign(plan, { assets, counts: { ...plan.counts, assets: assets.length } });
    }
  }
  return { plan, custodians, tagFormat: settings.assetTag, shortCode: settings.shortCode, today };
}

export async function previewAssetImport(ctx: AuthContext, file: { bytes: Uint8Array; fileName: string }) {
  assertInventoryManage(ctx);
  const { format, rows } = await readTable(file.bytes, file.fileName);
  const { plan } = await planAssets(prisma, rows, false);
  return { format, plan: { fileProblem: plan.fileProblem, problems: plan.problems, counts: plan.counts }, digest: tableDigest(rows), canConfirm: plan.fileProblem === null && plan.problems.length === 0 && plan.assets.length > 0 };
}

export async function confirmAssetImport(ctx: AuthContext, file: { digest: string; bytes: Uint8Array; fileName: string }) {
  assertInventoryManage(ctx);
  const { rows } = await readTable(file.bytes, file.fileName);
  if (tableDigest(rows) !== file.digest) throw new ConflictError("This is not the file you checked. Check it again before importing.");
  try {
    return await prisma.$transaction(
      async (tx) => {
        await lockTimeout(tx);
        await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtext(${ASSET_LOCK}))`;
        const { plan, custodians, tagFormat, shortCode, today } = await planAssets(tx, rows, true);
        if (plan.fileProblem) throw new ValidationError(plan.fileProblem);
        if (plan.problems.length) throw new ConflictError(`The file has ${plan.problems.length} problem row(s) now. Check the file again.`);
        if (plan.assets.length === 0) throw new ConflictError("Every asset in this file is already registered. Nothing to import.");

        // ─── Sequences LAST (§2.7 "Asset create") ───
        if (tagFormat) {
          const floors = new Map<string, number>();
          for (const a of plan.assets) {
            const legacy = a.assetTag ? legacySequenceOf(a.assetTag, tagFormat, shortCode) : null;
            if (!legacy) continue;
            if (legacy.seq > LEGACY_SEQ_MAX) throw new ConflictError("A legacy tag in the file is too large. Check the file again.");
            for (const key of legacyKeys(ASSET_TAG_SEQUENCE, tagFormat, legacy)) floors.set(key, Math.max(floors.get(key) ?? 0, legacy.seq));
          }
          for (const [key, floor] of [...floors].sort(([a], [b]) => a.localeCompare(b))) await ensureSequenceAtLeast(tx, key, floor);
        }
        const blanks = plan.assets.filter((a) => !a.assetTag).length;
        let generated: string[] = [];
        if (blanks) {
          if (!tagFormat) throw new ConflictError("Set the asset tag format first, or give every asset its tag.");
          const tokens = { code: shortCode ?? undefined, year: Number(today.slice(0, 4)) };
          const first = await nextSequenceBlock(tx, sequenceKey(ASSET_TAG_SEQUENCE, tagFormat, tokens), blanks);
          generated = Array.from({ length: blanks }, (_, i) => formatSequence(tagFormat, first + i, tokens));
        }
        let g = 0;
        const tags = plan.assets.map((a) => a.assetTag ?? generated[g++]!);
        const ids = plan.assets.map(() => newRowId());
        const status = (a: { custodianCode: string | null }) => (a.custodianCode ? ("IN_USE" as const) : ("IN_STORE" as const));
        await tx.asset.createMany({
          data: plan.assets.map((a, i) => ({
            id: ids[i]!,
            assetTag: tags[i]!,
            categoryId: a.categoryId,
            name: a.name,
            makeModel: a.makeModel,
            serialNo: a.serialNo,
            purchasedOn: a.purchasedOn ? day(a.purchasedOn) : null,
            purchaseCost: a.purchaseCost,
            vendorId: a.vendorId,
            warrantyUntil: a.warrantyUntil ? day(a.warrantyUntil) : null,
            locationId: a.locationId,
            custodianEmployeeId: a.custodianCode ? custodians.get(a.custodianCode)! : null,
            status: status(a),
          })),
        });
        await tx.assetEvent.createMany({
          data: plan.assets.map((a, i) => ({ assetId: ids[i]!, kind: "CREATED" as const, toLocationId: a.locationId, toCustodianId: a.custodianCode ? custodians.get(a.custodianCode)! : null, toStatus: status(a), occurredOn: day(today), actorId: ctx.userId })),
        });
        const entries: AuditEntry[] = plan.assets.map((a, i) => ({ action: "inventory.asset.create", entityType: "Asset", entityId: ids[i]!, after: { assetTag: tags[i], legacy: a.assetTag !== null, locationId: a.locationId, source: "import" } }));
        entries.push({ action: "inventory.asset_import", entityType: "Asset", entityId: "import", after: { ...plan.counts, generatedFrom: generated[0] ?? null, generatedTo: generated.at(-1) ?? null } });
        await auditMany(tx, actorOf(ctx), entries);
        return { ...plan.counts, generatedFrom: generated[0] ?? null, generatedTo: generated.at(-1) ?? null };
      },
      { timeout: 60_000, maxWait: 10_000 },
    );
  } catch (e) {
    if (isUniqueViolation(e, "assetTag")) throw new ConflictError("An asset tag was just used, or a generated tag collides with a legacy one. Check the file again.");
    return busy(e);
  }
}
