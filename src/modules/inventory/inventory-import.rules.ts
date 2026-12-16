import { dataRows, InFileKeys, isIsoDate, matchHeader, ProblemList, type ImportTable } from "@/lib/import/flow";
import { canonicalAssetTag, nameKey } from "./stock-rules";

/**
 * Phase 7F-M3 — pure planning of the two go-live inventory imports (O31, ADR-056). No I/O.
 *   Opening stock: one row per (item, location) with the count on hand; written as RECEIPT movements with the fixed
 *   reference OPENING_REFERENCE. Idempotent: an (item, location) that already has an opening receipt is skipped.
 *   Asset register: one row per asset; a legacy tag kept as written (counter raised), a blank tag generated. Idempotent
 *   by tag, or — for a blank tag — by (category, serial number).
 * Items, categories, locations and vendors must exist (the import never creates master data). Quantities are whole
 * units (O16); money is a plain amount like 2500 or 2499.50.
 */
export const OPENING_REFERENCE = "Opening stock (import)";
export const MAX_OPENING_QUANTITY = 1_000_000;
const MONEY = /^\d{1,10}(\.\d{1,2})?$/;

export interface Master {
  id: string;
  nameKey: string;
  isActive: boolean;
}

// ─── Opening stock ────────────────────────────────────────────────────────────────────────────────────────────────

export const OPENING_STOCK_HEADER = ["Item", "Location", "Quantity"] as const;
export const OPENING_STOCK_EXAMPLE: readonly string[] = ["(example — delete this row) A4 paper ream", "Main store", "40"];

export interface OpeningLine {
  row: number;
  itemId: string;
  locationId: string;
  quantity: number;
}
export interface OpeningPlan {
  fileProblem: string | null;
  problems: { row: number; message: string }[];
  lines: OpeningLine[];
  counts: { rows: number; lines: number; skipped: number; units: number };
}

export function planOpeningStock(table: ImportTable, input: { items: readonly Master[]; locations: readonly Master[]; alreadyOpened: ReadonlySet<string> }): OpeningPlan {
  const empty = (fileProblem: string): OpeningPlan => ({ fileProblem, problems: [], lines: [], counts: { rows: 0, lines: 0, skipped: 0, units: 0 } });
  const match = matchHeader(table, OPENING_STOCK_HEADER, OPENING_STOCK_HEADER);
  if (match.problem) return empty(match.problem);
  const items = new Map(input.items.map((i) => [i.nameKey, i]));
  const locations = new Map(input.locations.map((l) => [l.nameKey, l]));
  const problems = new ProblemList();
  const seen = new InFileKeys();
  const lines: OpeningLine[] = [];
  let rows = 0;
  let skipped = 0;
  for (const { rowNo, get } of dataRows(table, match, OPENING_STOCK_HEADER)) {
    rows++;
    const bad = (m: string) => problems.add(rowNo, m);
    const item = items.get(nameKey(get("Item")));
    if (!item) { bad(`No item named "${get("Item")}". Add it under Inventory → Items first.`); continue; }
    const loc = locations.get(nameKey(get("Location")));
    if (!loc) { bad(`No location named "${get("Location")}". Add it under Inventory → Setup first.`); continue; }
    if (!loc.isActive) { bad(`The location "${get("Location")}" is no longer in use.`); continue; }
    const q = get("Quantity").replace(/,/g, "");
    const quantity = /^\d{1,7}$/.test(q) ? Number(q) : Number.NaN;
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > MAX_OPENING_QUANTITY) { bad(`Quantity must be a whole number from 1 to ${MAX_OPENING_QUANTITY.toLocaleString("en-IN")}.`); continue; }
    const key = `${item.id}|${loc.id}`;
    const first = seen.seen(key, rowNo);
    if (first !== null) { bad(`The same item and location are on row ${first}. Put the total on one row.`); continue; }
    if (input.alreadyOpened.has(key)) { skipped++; continue; }
    lines.push({ row: rowNo, itemId: item.id, locationId: loc.id, quantity });
  }
  if (rows === 0) return empty("The file has no rows to import.");
  return { fileProblem: null, problems: problems.problems, lines, counts: { rows, lines: lines.length, skipped, units: lines.reduce((a, l) => a + l.quantity, 0) } };
}

// ─── Asset register ───────────────────────────────────────────────────────────────────────────────────────────────

export const ASSET_IMPORT_HEADER = ["Asset Tag", "Name", "Category", "Location", "Custodian Employee Code", "Make / Model", "Serial No", "Purchased On", "Purchase Cost", "Vendor", "Warranty Until"] as const;
export type AssetImportColumn = (typeof ASSET_IMPORT_HEADER)[number];
const ASSET_REQUIRED: readonly AssetImportColumn[] = ["Name", "Category", "Location"];
export const ASSET_IMPORT_EXAMPLE: readonly string[] = ["(example — delete this row) LAB/PC/07", "Desktop computer", "Computers", "Computer lab", "", "Example Model 5", "SN-0001", "2021-07-15", "32000", "", "2024-07-14"];

export interface ExistingAsset {
  assetTag: string;
  categoryId: string;
  nameKey: string;
  serialKey: string | null;
}
export interface PlannedAsset {
  row: number;
  /** null = generate from the tag format. */
  assetTag: string | null;
  name: string;
  categoryId: string;
  locationId: string;
  custodianCode: string | null;
  makeModel: string | null;
  serialNo: string | null;
  purchasedOn: string | null;
  purchaseCost: string | null;
  vendorId: string | null;
  warrantyUntil: string | null;
}
export interface AssetPlan {
  fileProblem: string | null;
  problems: { row: number; message: string }[];
  assets: PlannedAsset[];
  counts: { rows: number; assets: number; skipped: number; legacyTags: number; generatedTags: number; unrecognisable: number };
}
export interface AssetImportContext {
  categories: readonly (Master & { kind: "CONSUMABLE" | "ASSET" })[];
  locations: readonly Master[];
  vendors: readonly Master[];
  /** Current staff by employee code (ACTIVE, not removed). */
  custodians: ReadonlySet<string>;
  /** Assets whose tag, or (category, serial), appears in the file (removed ones included for tags). */
  existing: readonly ExistingAsset[];
  hasTagFormat: boolean;
  today: string;
}

const text = (v: string, max: number): string | null | undefined => (v === "" ? null : v.length > max ? undefined : v);
export const serialKeyOf = (v: string) => v.normalize("NFKC").trim().toUpperCase().replace(/\s+/g, "");

export function planAssetImport(table: ImportTable, input: AssetImportContext): AssetPlan {
  const empty = (fileProblem: string): AssetPlan => ({ fileProblem, problems: [], assets: [], counts: { rows: 0, assets: 0, skipped: 0, legacyTags: 0, generatedTags: 0, unrecognisable: 0 } });
  const match = matchHeader(table, ASSET_IMPORT_HEADER, ASSET_REQUIRED);
  if (match.problem) return empty(match.problem);
  const cats = new Map(input.categories.map((c) => [c.nameKey, c]));
  const locs = new Map(input.locations.map((l) => [l.nameKey, l]));
  const vendors = new Map(input.vendors.map((v) => [v.nameKey, v]));
  const byTag = new Map(input.existing.map((a) => [a.assetTag, a]));
  const bySerial = new Map(input.existing.filter((a) => a.serialKey).map((a) => [`${a.categoryId}|${a.serialKey}`, a]));
  const problems = new ProblemList();
  const tags = new InFileKeys();
  const serials = new InFileKeys();
  const assets: PlannedAsset[] = [];
  let rows = 0;
  let skipped = 0;
  for (const { rowNo, get } of dataRows(table, match, ASSET_IMPORT_HEADER)) {
    rows++;
    const bad = (m: string) => problems.add(rowNo, m);
    const rawTag = get("Asset Tag");
    const assetTag = rawTag === "" ? null : canonicalAssetTag(rawTag);
    if (rawTag !== "" && !assetTag) { bad("Asset Tag: letters, digits and / . _ - only; at most 30."); continue; }
    const name = get("Name");
    if (!name || name.length > 120) { bad(name ? "Name is longer than 120 characters." : "Enter the asset's name."); continue; }
    const cat = cats.get(nameKey(get("Category")));
    if (!cat) { bad(`No category named "${get("Category")}".`); continue; }
    if (cat.kind !== "ASSET") { bad(`"${get("Category")}" is a consumables category. Choose an asset category.`); continue; }
    if (!cat.isActive) { bad(`The category "${get("Category")}" is no longer in use.`); continue; }
    const serialNo = text(get("Serial No"), 60);
    if (serialNo === undefined) { bad("Serial No is longer than 60 characters."); continue; }
    const serialKey = serialNo ? serialKeyOf(serialNo) : null;
    if (assetTag) {
      const first = tags.seen(assetTag, rowNo);
      if (first !== null) { bad(`Asset Tag ${assetTag} is also on row ${first}.`); continue; }
      const had = byTag.get(assetTag);
      if (had) {
        if (had.categoryId === cat.id && had.nameKey === nameKey(name)) { skipped++; continue; }
        bad(`Asset Tag ${assetTag} is already used by another asset.`);
        continue;
      }
    } else if (serialKey) {
      const had = bySerial.get(`${cat.id}|${serialKey}`);
      if (had) { skipped++; continue; }
    } else if (!input.hasTagFormat) {
      bad("Enter the asset tag, or set the tag format (Inventory → Assets → Tag format) so tags can be generated.");
      continue;
    }
    if (serialKey) {
      const first = serials.seen(`${cat.id}|${serialKey}`, rowNo);
      if (first !== null) { bad(`The same category and serial number are on row ${first}.`); continue; }
    }
    const loc = locs.get(nameKey(get("Location")));
    if (!loc) { bad(`No location named "${get("Location")}".`); continue; }
    if (!loc.isActive) { bad(`The location "${get("Location")}" is no longer in use.`); continue; }
    const custodianCode = get("Custodian Employee Code") === "" ? null : get("Custodian Employee Code").normalize("NFKC").toUpperCase().replace(/\s+/g, "");
    if (custodianCode && !input.custodians.has(custodianCode)) { bad(`No current staff member with employee code ${custodianCode}.`); continue; }
    const makeModel = text(get("Make / Model"), 120);
    if (makeModel === undefined) { bad("Make / Model is longer than 120 characters."); continue; }
    const purchasedOn = get("Purchased On") || null;
    if (purchasedOn && (!isIsoDate(purchasedOn) || purchasedOn > input.today)) { bad("Purchased On must be a date like 2021-07-15, not in the future."); continue; }
    const warrantyUntil = get("Warranty Until") || null;
    if (warrantyUntil && (!isIsoDate(warrantyUntil) || (purchasedOn !== null && warrantyUntil < purchasedOn))) { bad("Warranty Until must be a date on or after the purchase date."); continue; }
    const cost = get("Purchase Cost").replace(/^₹\s*/, "").replace(/,/g, "");
    if (cost !== "" && !MONEY.test(cost)) { bad("Purchase Cost must be an amount like 32000 or 31999.50."); continue; }
    let vendorId: string | null = null;
    if (get("Vendor") !== "") {
      const v = vendors.get(nameKey(get("Vendor")));
      if (!v) { bad(`No vendor named "${get("Vendor")}".`); continue; }
      if (!v.isActive) { bad(`The vendor "${get("Vendor")}" is no longer in use.`); continue; }
      vendorId = v.id;
    }
    assets.push({ row: rowNo, assetTag, name, categoryId: cat.id, locationId: loc.id, custodianCode, makeModel, serialNo, purchasedOn, purchaseCost: cost === "" ? null : cost, vendorId, warrantyUntil });
  }
  if (rows === 0) return empty("The file has no rows to import.");
  return {
    fileProblem: null,
    problems: problems.problems,
    assets,
    counts: {
      rows,
      assets: assets.length,
      skipped,
      legacyTags: assets.filter((a) => a.assetTag).length,
      generatedTags: assets.filter((a) => !a.assetTag).length,
      // No tag and no serial: a second import of the same file can't recognise these rows.
      unrecognisable: assets.filter((a) => !a.assetTag && !a.serialNo).length,
    },
  };
}

/** Tags, (category name, serial) pairs and custodian codes the file mentions — what the service must look up. */
export function assetImportLookups(table: ImportTable): { tags: string[]; serialKeys: string[]; serialRaw: string[]; custodianCodes: string[] } {
  const match = matchHeader(table, ASSET_IMPORT_HEADER, ASSET_REQUIRED);
  if (match.problem) return { tags: [], serialKeys: [], serialRaw: [], custodianCodes: [] };
  const tags = new Set<string>();
  const serialKeys = new Set<string>();
  const serialRaw = new Set<string>();
  const codes = new Set<string>();
  for (const { get } of dataRows(table, match, ASSET_IMPORT_HEADER)) {
    const t = canonicalAssetTag(get("Asset Tag"));
    if (t) tags.add(t);
    if (get("Serial No")) {
      serialKeys.add(serialKeyOf(get("Serial No")));
      serialRaw.add(get("Serial No"));
    }
    if (get("Custodian Employee Code")) codes.add(get("Custodian Employee Code").normalize("NFKC").toUpperCase().replace(/\s+/g, ""));
  }
  return { tags: [...tags], serialKeys: [...serialKeys], serialRaw: [...serialRaw], custodianCodes: [...codes] };
}
