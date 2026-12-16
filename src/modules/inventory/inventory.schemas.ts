import { z } from "zod";
import { ASSET_STATUSES } from "./stock-rules";

/** Kept equal to `OPENING_REFERENCE` (inventory-import.rules; unit-tested): only the opening import may use it (review 7F-M3 L3). */
export const RESERVED_OPENING_REFERENCE = "Opening stock (import)";

/** Phase 7D inputs; every schema `.strict()`. Quantities are whole units (O16); money Decimal(12,2) as strings. */
const id = z.string().trim().min(1).max(64);
const optId = z
  .string()
  .trim()
  .max(64)
  .default("")
  .transform((v) => (v === "" ? null : v));
const version = z.coerce.number().int().min(1);
const name = (max: number) => z.string().trim().min(1, "Enter a name.").max(max, `At most ${max} characters.`);
const optText = (max: number) =>
  z
    .string()
    .trim()
    .max(max, `At most ${max} characters.`)
    .default("")
    .transform((v) => (v === "" ? null : v));
const day = z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, "Use a date (YYYY-MM-DD).");
const optDay = z
  .string()
  .trim()
  .default("")
  .refine((v) => v === "" || /^\d{4}-\d{2}-\d{2}$/.test(v), "Use a date (YYYY-MM-DD).")
  .transform((v) => (v === "" ? null : v));
const qty = z.coerce.number({ message: "Enter a whole number." }).int("Enter a whole number.").min(1, "At least 1.").max(1_000_000, "Too large.");
const optMoney = z
  .string()
  .trim()
  .default("")
  .refine((v) => v === "" || (/^\d{1,10}(\.\d{1,2})?$/.test(v) && Number(v) >= 0), "Enter an amount like 250 or 250.50.")
  .transform((v) => (v === "" ? null : v));
const reason = z.string().trim().min(3, "Give a reason (3–300 characters).").max(300, "Give a reason (3–300 characters).");

/** Optional whole number: "" (empty field) → null, never 0. */
const optCount = z.preprocess((v) => (v === "" || v === undefined ? null : v), z.coerce.number().int("Enter a whole number.").min(0).max(1_000_000).nullable());

export const masterKindSchema = z.enum(["category", "location", "vendor"]);
export const createCategorySchema = z.object({ name: name(80), kind: z.enum(["CONSUMABLE", "ASSET"]) }).strict();
export const createLocationSchema = z.object({ name: name(80), kind: z.enum(["STORE", "ROOM", "LAB", "OFFICE", "OTHER"]) }).strict();
export const createVendorSchema = z
  .object({
    name: name(120),
    phone: optText(15).refine((v) => v === null || /^[0-9+ -]{6,15}$/.test(v), "Enter a phone number."),
    gstin: optText(15).refine((v) => v === null || /^[0-9A-Z]{15}$/.test(v.toUpperCase()), "A GSTIN has 15 letters and digits."),
  })
  .strict();
export const toggleMasterSchema = z.object({ kind: masterKindSchema, id, active: z.enum(["on", "off"]) }).strict();

export const createItemSchema = z
  .object({ categoryId: id, name: name(120), unit: name(12), reorderLevel: optCount })
  .strict();
export const updateItemSchema = z
  .object({ id, name: name(120), unit: name(12), reorderLevel: optCount })
  .strict();

export const receiveSchema = z
  .object({ itemId: id, locationId: id, quantity: qty, unitCost: optMoney, vendorId: optId, reference: optText(40).refine((v) => v === null || v === undefined || v.trim().toLowerCase() !== RESERVED_OPENING_REFERENCE.toLowerCase(), "This reference is reserved for the opening stock import."), occurredOn: day })
  .strict();
export const issueStockSchema = z
  .object({ itemId: id, locationId: id, quantity: qty, employeeId: optId, issuedToText: optText(80), reference: optText(40), occurredOn: day })
  .strict()
  .refine((v) => v.employeeId !== null || v.issuedToText !== null, { message: "Say who it was issued to (a staff member or a short note).", path: ["issuedToText"] });
export const transferSchema = z
  .object({ itemId: id, fromLocationId: id, toLocationId: id, quantity: qty, occurredOn: day })
  .strict()
  .refine((v) => v.fromLocationId !== v.toLocationId, { message: "Choose a different location.", path: ["toLocationId"] });
export const adjustSchema = z.object({ itemId: id, locationId: id, counted: z.coerce.number().int().min(0).max(1_000_000), reason, occurredOn: day }).strict();
export const writeOffSchema = z.object({ itemId: id, locationId: id, quantity: qty, reason, occurredOn: day }).strict();
export const reverseSchema = z.object({ movementId: id, reason }).strict();

export const stockListSchema = z
  .object({ q: z.string().trim().max(100).default(""), low: z.enum(["", "1"]).default(""), page: z.coerce.number().int().min(1).max(1000).default(1) })
  .strict();

export const createAssetSchema = z
  .object({
    categoryId: id,
    name: name(120),
    makeModel: optText(120),
    serialNo: optText(60),
    purchasedOn: optDay,
    purchaseCost: optMoney,
    vendorId: optId,
    warrantyUntil: optDay,
    locationId: id,
    custodianEmployeeId: optId,
    legacyTag: optText(30),
  })
  .strict();
export const moveAssetSchema = z.object({ id, version, locationId: id, custodianEmployeeId: optId, occurredOn: day, note: optText(200) }).strict();
export const assetStatusSchema = z.object({ id, version, status: z.enum(ASSET_STATUSES).exclude(["DISPOSED"]), occurredOn: day, note: optText(200) }).strict();
export const openMaintenanceSchema = z
  .object({ assetId: id, kind: z.enum(["REPAIR", "SERVICE", "AMC", "INSPECTION"]), openedOn: day, vendorId: optId, cost: optMoney, description: z.string().trim().min(3).max(500), nextDueOn: optDay })
  .strict();
export const closeMaintenanceSchema = z.object({ id, version, closedOn: day, cost: optMoney, nextDueOn: optDay }).strict();
export const proposeDisposalSchema = z
  .object({ assetId: id, method: z.enum(["SOLD", "SCRAPPED", "DONATED", "LOST", "RETURNED"]), reason, amountRecovered: optMoney })
  .strict();
export const decideDisposalSchema = z.object({ id, version, decision: z.enum(["APPROVE", "REJECT"]), note: optText(300) }).strict();
export const assetListSchema = z
  .object({ q: z.string().trim().max(100).default(""), status: z.enum(["", ...ASSET_STATUSES]).default(""), page: z.coerce.number().int().min(1).max(1000).default(1) })
  .strict();
export const assetTagFormatSchema = z.object({ assetTag: z.string().trim().max(60) }).strict();
