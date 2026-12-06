import { z } from "zod";
import { idField, isoDateSchema, optionalPhoneField, optionalTextField, versionField } from "@/modules/students/person.schemas";
import { VEHICLE_DOCUMENT_TYPES } from "@/modules/settings/settings.schemas";
import { canonicalLicence, canonicalRegistration } from "./transport-rules";

export { VEHICLE_DOCUMENT_TYPES };

/**
 * Phase 7A-M2 — vehicles, vehicle documents and crew (PHASE_7_PLAN.md §5, O6–O8). `.strict()`. Free text is NFC,
 * trimmed and single-line; the service re-checks every rule under its locks (duplicates, employee eligibility).
 */
export const PATH_ID = /^[A-Za-z0-9]{10,64}$/;

const CONTROL = /[\u0000-\u001F\u007F​-‏‪-‮⁦-⁩﻿]/;
const line = (label: string, max: number) =>
  z
    .string()
    .transform((v) => v.normalize("NFC").trim().replace(/\s+/g, " "))
    .pipe(z.string().min(1, `Enter the ${label}.`).max(max, `Use at most ${max} characters.`))
    .refine((v) => !CONTROL.test(v), "Remove special characters.");
const optionalLine = (max: number) =>
  optionalTextField(max).refine((v) => v === null || !CONTROL.test(v), "Remove special characters.");
const optionalDate = z.union([z.literal(""), isoDateSchema]).transform((v) => (v === "" ? null : v));

export const VEHICLE_KINDS = ["BUS", "MINIBUS", "VAN", "CAR", "OTHER"] as const;
export const VEHICLE_OWNERSHIP = ["OWNED", "CONTRACTED"] as const;
export const VEHICLE_STATUSES = ["ACTIVE", "OUT_OF_SERVICE", "RETIRED"] as const;
export const CREW_ROLES = ["DRIVER", "CONDUCTOR", "ATTENDANT"] as const;

const registrationNo = z
  .string()
  .transform((v) => canonicalRegistration(v) ?? `invalid:${v}`)
  .pipe(z.string().regex(/^[A-Z0-9]{4,15}$/, "Enter the registration number as on the RC (letters and digits)."));

const vehicleFields = {
  registrationNo,
  label: line("vehicle name (e.g. Bus 3)", 40),
  kind: z.enum(VEHICLE_KINDS, "Choose the kind of vehicle."),
  seatingCapacity: z.coerce.number("Enter the number of seats.").int("Whole seats only.").min(1, "At least 1 seat.").max(100, "At most 100 seats."),
  ownership: z.enum(VEHICLE_OWNERSHIP, "Choose who owns the vehicle."),
  contractorName: optionalLine(120),
};
type VehicleShape = { ownership: (typeof VEHICLE_OWNERSHIP)[number]; contractorName: string | null };
function contractor(v: VehicleShape, ctx: z.RefinementCtx) {
  if (v.ownership === "CONTRACTED" && !v.contractorName) ctx.addIssue({ code: "custom", path: ["contractorName"], message: "Enter the contractor for a contracted vehicle." });
  if (v.ownership === "OWNED" && v.contractorName) ctx.addIssue({ code: "custom", path: ["contractorName"], message: "Only contracted vehicles have a contractor." });
}
export const createVehicleSchema = z.object(vehicleFields).strict().superRefine(contractor);
export const updateVehicleSchema = z
  .object({ id: idField, version: versionField, ...vehicleFields })
  .strict()
  .superRefine(contractor);
export const vehicleStatusSchema = z.object({ id: idField, version: versionField, status: z.enum(VEHICLE_STATUSES, "Choose a status.") }).strict();
export type CreateVehicleInput = z.infer<typeof createVehicleSchema>;
export type UpdateVehicleInput = z.infer<typeof updateVehicleSchema>;
export type VehicleStatusInput = z.infer<typeof vehicleStatusSchema>;

/** Multipart fields of a vehicle-document upload (the file itself is validated by lib/storage). */
export const vehicleDocumentFieldsSchema = z
  .object({
    type: z.enum(VEHICLE_DOCUMENT_TYPES, "Choose the document type."),
    label: optionalLine(60),
    number: optionalLine(40),
    issuedOn: isoDateSchema,
    expiresOn: optionalDate,
  })
  .strict()
  .superRefine((v, ctx) => {
    if (v.type === "OTHER" && !v.label) ctx.addIssue({ code: "custom", path: ["label"], message: "Name the document." });
    if (v.expiresOn && v.expiresOn < v.issuedOn) ctx.addIssue({ code: "custom", path: ["expiresOn"], message: "The expiry date can't be before the issue date." });
  });
export type VehicleDocumentFields = z.infer<typeof vehicleDocumentFieldsSchema>;

const licenceNo = z
  .string()
  .transform((v) => (v.trim() === "" ? null : (canonicalLicence(v) ?? `invalid:${v}`)))
  .pipe(z.string().regex(/^[A-Z0-9]{6,20}$/, "Enter the licence number as printed (letters and digits).").nullable());

const crewFields = {
  role: z.enum(CREW_ROLES, "Choose the role."),
  /** "EMPLOYEE" = a staff member (NON_TEACHING, ACTIVE); "EXTERNAL" = a person from an agency (contracted buses). */
  kind: z.enum(["EMPLOYEE", "EXTERNAL"], "Choose staff member or external person."),
  employeeId: z.string().trim().max(64),
  externalName: optionalLine(120),
  externalPhone: optionalPhoneField,
  agency: optionalLine(120),
  licenceNo,
  licenceExpiresOn: optionalDate,
};
type CrewShape = {
  role: (typeof CREW_ROLES)[number];
  kind: "EMPLOYEE" | "EXTERNAL";
  employeeId: string;
  externalName: string | null;
  externalPhone: string | null;
  agency: string | null;
  licenceNo: string | null;
  licenceExpiresOn: string | null;
};
function crewRules(v: CrewShape, ctx: z.RefinementCtx) {
  if (v.kind === "EMPLOYEE" && v.employeeId === "") ctx.addIssue({ code: "custom", path: ["employeeId"], message: "Choose the staff member." });
  if (v.kind === "EXTERNAL" && !v.externalName) ctx.addIssue({ code: "custom", path: ["externalName"], message: "Enter the person's name." });
  if (v.kind === "EMPLOYEE" && (v.externalName || v.externalPhone || v.agency)) ctx.addIssue({ code: "custom", path: ["externalName"], message: "Name, phone and agency are only for external people." });
  if (v.role === "DRIVER" && !v.licenceNo) ctx.addIssue({ code: "custom", path: ["licenceNo"], message: "A driver needs a licence number." });
  if (v.role === "DRIVER" && !v.licenceExpiresOn) ctx.addIssue({ code: "custom", path: ["licenceExpiresOn"], message: "A driver needs the licence expiry date." });
  if (!v.licenceNo && v.licenceExpiresOn) ctx.addIssue({ code: "custom", path: ["licenceNo"], message: "Enter the licence number for this expiry date." });
}
export const createCrewSchema = z.object(crewFields).strict().superRefine(crewRules);
export const updateCrewSchema = z
  .object({ id: idField, version: versionField, ...crewFields })
  .strict()
  .superRefine(crewRules);
export const crewActiveSchema = z.object({ id: idField, version: versionField, isActive: z.boolean() }).strict();
export type CreateCrewInput = z.infer<typeof createCrewSchema>;
export type UpdateCrewInput = z.infer<typeof updateCrewSchema>;
export type CrewActiveInput = z.infer<typeof crewActiveSchema>;
