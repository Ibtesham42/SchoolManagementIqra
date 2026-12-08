import { describe, expect, it } from "vitest";
import { ForbiddenError } from "@/lib/errors";
import { buildPermissionMap, type AuthContext } from "@/lib/rbac/authorize";
import { normalizeGrant, ROLES, type Scope } from "@/lib/rbac/catalog";
import { transportSettingsFormSchema } from "@/modules/settings/settings.schemas";
import { canEditTransportSettings, updateTransportSettings } from "@/modules/settings/settings.service";
import { addCrewLicenceScan, createCrew, listCrew, readCrewLicenceScan, searchCrewEmployees, setCrewActive, toCrewView, updateCrew } from "@/modules/transport/crew.service";
import { getTransportDashboard, transportExpiryContext, transportSettingsForEditor } from "@/modules/transport/transport-dashboard.service";
import { canManageTransport, canReadTransport, canSeeLicence } from "@/modules/transport/transport.policy";
import { createCrewSchema, createVehicleSchema, crewActiveSchema, PATH_ID, updateVehicleSchema, vehicleDocumentFieldsSchema, vehicleStatusSchema } from "@/modules/transport/transport.schemas";
import { addVehicleDocument, listVehicleDocuments, readVehicleDocument, removeVehicleDocument } from "@/modules/transport/vehicle-documents.service";
import { createVehicle, getVehicle, listVehicles, removeVehicle, setVehicleStatus, updateVehicle } from "@/modules/transport/vehicles.service";

/** Phase 7A-M2 — transport gates over every seeded role, the ALL-only rule, and the vehicle / document / crew inputs. */
function roleCtx(roleKey: string): AuthContext {
  const role = ROLES.find((r) => r.key === roleKey)!;
  const rows = role.grants.map(normalizeGrant).map((g) => ({ roleKey, isSystem: !!role.isSystem, permissionKey: g.key, scope: g.scope }));
  return { userId: "u", username: "u", displayName: "U", roleKeys: [roleKey], sessionId: "s", isSuperAdmin: roleKey === "SUPER_ADMIN", permissions: buildPermissionMap(rows) };
}
function customCtx(grants: [string, Scope][]): AuthContext {
  const rows = grants.map(([permissionKey, scope]) => ({ roleKey: "CUSTOM", isSystem: false, permissionKey, scope }));
  return { userId: "u", username: "u", displayName: "U", roleKeys: ["CUSTOM"], sessionId: "s", isSuperAdmin: false, permissions: buildPermissionMap(rows) };
}
const holds = (roleKey: string, key: string) =>
  ROLES.find((r) => r.key === roleKey)!
    .grants.map(normalizeGrant)
    .some((g) => g.key === key && g.scope === "ALL");

const ID = "cvehicle000000000000000001";
const DOC = "cdocument00000000000000001";

describe("transport gates over every seeded role", () => {
  for (const role of ROLES) {
    const ctx = roleCtx(role.key);
    const read = ["transport.read", "transport.manage", "transport.assign"].some((k) => holds(role.key, k));
    const manage = holds(role.key, "transport.manage");

    it(`${role.key}: read=${read} manage=${manage}`, () => {
      expect(canReadTransport(ctx)).toBe(read);
      expect(canManageTransport(ctx)).toBe(manage);
      expect(canSeeLicence(ctx)).toBe(manage);
    });

    if (!read) {
      it(`${role.key}: every read service refuses before the database`, async () => {
        for (const call of [listVehicles(ctx), getVehicle(ctx, ID), listVehicleDocuments(ctx, ID), readVehicleDocument(ctx, ID, DOC), listCrew(ctx), getTransportDashboard(ctx), transportExpiryContext(ctx)]) {
          await expect(call).rejects.toBeInstanceOf(ForbiddenError);
        }
      });
    }
    if (!manage) {
      it(`${role.key}: every write service (and the licence scan) refuses before the database`, async () => {
        const bytes = { bytes: new Uint8Array([1]), fileName: "x.pdf" };
        const calls = [
          createVehicle(ctx, { registrationNo: "KA01AB1234", label: "Bus 1", kind: "BUS", seatingCapacity: 40, ownership: "OWNED", contractorName: null }),
          updateVehicle(ctx, { id: ID, version: 1, registrationNo: "KA01AB1234", label: "Bus 1", kind: "BUS", seatingCapacity: 40, ownership: "OWNED", contractorName: null }),
          setVehicleStatus(ctx, { id: ID, version: 1, status: "RETIRED" }),
          removeVehicle(ctx, { id: ID, version: 1 }),
          addVehicleDocument(ctx, ID, { type: "INSURANCE", label: null, number: null, issuedOn: "2026-01-01", expiresOn: null }, bytes),
          removeVehicleDocument(ctx, ID, DOC),
          createCrew(ctx, { role: "CONDUCTOR", kind: "EXTERNAL", employeeId: "", externalName: "A", externalPhone: null, agency: null, licenceNo: null, licenceExpiresOn: null }),
          updateCrew(ctx, { id: ID, version: 1, role: "CONDUCTOR", kind: "EXTERNAL", employeeId: "", externalName: "A", externalPhone: null, agency: null, licenceNo: null, licenceExpiresOn: null }),
          setCrewActive(ctx, { id: ID, version: 1, isActive: false }),
          searchCrewEmployees(ctx, ""),
          addCrewLicenceScan(ctx, ID, bytes),
          readCrewLicenceScan(ctx, ID),
        ];
        for (const call of calls) await expect(call).rejects.toBeInstanceOf(ForbiddenError);
      });
    }
  }

  it("the Transport Manager reads and manages; at least one other role only reads", () => {
    expect(canManageTransport(roleCtx("TRANSPORT_MANAGER"))).toBe(true);
    expect(ROLES.some((r) => canReadTransport(roleCtx(r.key)) && !canManageTransport(roleCtx(r.key)))).toBe(true);
  });

  it("every transport permission is honoured at ALL only (a narrower custom grant gives nothing)", () => {
    for (const scope of ["ASSIGNED", "SELF", "OWN_CHILDREN", "OWN_RECORD"] as Scope[]) {
      const ctx = customCtx([
        ["transport.read", scope],
        ["transport.manage", scope],
        ["transport.assign", scope],
      ]);
      expect(canReadTransport(ctx)).toBe(false);
      expect(canManageTransport(ctx)).toBe(false);
    }
    expect(canReadTransport(customCtx([["transport.assign", "ALL"]]))).toBe(true);
  });

  it("portal accounts never pass, whatever they hold", () => {
    const ctx = { ...customCtx([["transport.manage", "ALL"]]), portal: { kind: "GUARDIAN" } } as unknown as AuthContext;
    expect(canReadTransport(ctx)).toBe(false);
    expect(canManageTransport(ctx)).toBe(false);
  });
});

describe("vehicle inputs", () => {
  const base = { registrationNo: " ka-01 ab 1234 ", label: "Bus  3", kind: "BUS", seatingCapacity: "40", ownership: "OWNED", contractorName: "" };

  it("canonicalises the registration and trims the name", () => {
    const r = createVehicleSchema.parse(base);
    expect(r).toMatchObject({ registrationNo: "KA01AB1234", label: "Bus 3", seatingCapacity: 40, contractorName: null });
  });
  it.each([
    [{ registrationNo: "KA" }, "registrationNo"],
    [{ registrationNo: "KA01@1234" }, "registrationNo"],
    [{ seatingCapacity: "0" }, "seatingCapacity"],
    [{ seatingCapacity: "101" }, "seatingCapacity"],
    [{ seatingCapacity: "4.5" }, "seatingCapacity"],
    [{ kind: "TRAIN" }, "kind"],
    [{ ownership: "CONTRACTED" }, "contractorName"],
    [{ contractorName: "Someone" }, "contractorName"],
    [{ label: "Bus‮3" }, "label"],
  ])("refuses %o", (patch, path) => {
    const r = createVehicleSchema.safeParse({ ...base, ...patch });
    expect(r.success).toBe(false);
    expect(r.error!.issues.map((i) => i.path[0])).toContain(path);
  });
  it("is strict", () => {
    expect(createVehicleSchema.safeParse({ ...base, status: "ACTIVE" }).success).toBe(false);
    expect(updateVehicleSchema.safeParse({ ...base, id: ID }).success).toBe(false); // version missing
  });
  it("status values", () => {
    expect(vehicleStatusSchema.safeParse({ id: ID, version: "2", status: "OUT_OF_SERVICE" }).success).toBe(true);
    expect(vehicleStatusSchema.safeParse({ id: ID, version: "2", status: "SCRAPPED" }).success).toBe(false);
  });
  it("path ids", () => {
    expect(PATH_ID.test(ID)).toBe(true);
    expect(PATH_ID.test("../x")).toBe(false);
    expect(PATH_ID.test("short")).toBe(false);
  });
});

describe("vehicle document fields", () => {
  const base = { type: "INSURANCE", label: "", number: "", issuedOn: "2026-04-01", expiresOn: "2027-03-31" };
  it("accepts a normal document and an open-ended one", () => {
    expect(vehicleDocumentFieldsSchema.parse(base)).toMatchObject({ label: null, number: null, expiresOn: "2027-03-31" });
    expect(vehicleDocumentFieldsSchema.parse({ ...base, type: "RC", expiresOn: "" }).expiresOn).toBeNull();
  });
  it("OTHER needs a name; expiry can't precede issue; dates must be real", () => {
    expect(vehicleDocumentFieldsSchema.safeParse({ ...base, type: "OTHER" }).success).toBe(false);
    expect(vehicleDocumentFieldsSchema.safeParse({ ...base, type: "OTHER", label: "Speed governor" }).success).toBe(true);
    expect(vehicleDocumentFieldsSchema.safeParse({ ...base, expiresOn: "2026-03-31" }).success).toBe(false);
    expect(vehicleDocumentFieldsSchema.safeParse({ ...base, issuedOn: "2026-02-30" }).success).toBe(false);
    expect(vehicleDocumentFieldsSchema.safeParse({ ...base, type: "GPS" }).success).toBe(false);
  });
});

describe("crew inputs (O8)", () => {
  const driver = { role: "DRIVER", kind: "EXTERNAL", employeeId: "", externalName: "Demo Driver", externalPhone: "", agency: "Demo Agency", licenceNo: "dl-01 2020 0001234", licenceExpiresOn: "2030-01-01" };
  it("a driver with a licence; the number is canonicalised", () => {
    expect(createCrewSchema.parse(driver)).toMatchObject({ licenceNo: "DL0120200001234", externalPhone: null });
  });
  it.each([
    [{ licenceNo: "" }, "licenceNo"],
    [{ licenceExpiresOn: "" }, "licenceExpiresOn"],
    [{ licenceNo: "AB1" }, "licenceNo"],
    [{ externalName: "" }, "externalName"],
    [{ kind: "EMPLOYEE" }, "employeeId"],
    [{ kind: "EMPLOYEE", employeeId: ID }, "externalName"],
  ])("refuses %o", (patch, path) => {
    const r = createCrewSchema.safeParse({ ...driver, ...patch });
    expect(r.success).toBe(false);
    expect(r.error!.issues.map((i) => i.path[0])).toContain(path);
  });
  it("conductors and attendants need no licence, but an expiry needs a number", () => {
    expect(createCrewSchema.safeParse({ ...driver, role: "CONDUCTOR", licenceNo: "", licenceExpiresOn: "" }).success).toBe(true);
    expect(createCrewSchema.safeParse({ ...driver, role: "ATTENDANT", licenceNo: "", licenceExpiresOn: "2030-01-01" }).success).toBe(false);
  });
  it("a staff member carries no external fields", () => {
    expect(createCrewSchema.safeParse({ ...driver, kind: "EMPLOYEE", employeeId: ID, externalName: "", agency: "" }).success).toBe(true);
  });
  it("activation flag is a boolean", () => {
    expect(crewActiveSchema.safeParse({ id: ID, version: "1", isActive: "false" }).success).toBe(false);
  });
});

describe("crew view: the licence number is masked unless the caller may see it", () => {
  const row = {
    id: ID,
    role: "DRIVER" as const,
    employeeId: null,
    externalName: "Demo Driver",
    externalPhone: "9000000000",
    agency: null,
    licenceNo: "DL0120200001234",
    licenceExpiresOn: new Date("2030-01-01T00:00:00Z"),
    licenceFileId: "f1",
    isActive: true,
    version: 1,
    employee: null,
  };
  it("masked for readers, full for managers", () => {
    const masked = toCrewView(row, false);
    expect(masked.licence).not.toBe(row.licenceNo);
    expect(masked.licence).not.toContain("20200001");
    expect(toCrewView(row, true).licence).toBe(row.licenceNo);
    expect(masked).toMatchObject({ kind: "EXTERNAL", name: "Demo Driver", hasLicenceScan: true });
    expect(JSON.stringify(masked)).not.toContain("licenceFileId");
  });
  it("a staff member's name and work phone come from the directory tier", () => {
    const staff = { fullName: "Demo Staff", employeeCode: "EMP-1", workPhone: "9000000001", employmentStatus: "ACTIVE", staffType: "NON_TEACHING", deletedAt: null };
    const v = toCrewView({ ...row, employeeId: "e1", externalName: null, externalPhone: null, employee: staff }, false);
    expect(v).toMatchObject({ kind: "EMPLOYEE", name: "Demo Staff", phone: "9000000001", employeeCode: "EMP-1", staffIneligible: false });
    expect(JSON.stringify(v)).not.toMatch(/employmentStatus|staffType/);
  });
  it("KI-114: a staff crew member who left, was removed or became teaching staff is flagged; external crew never", () => {
    const base = { ...row, employeeId: "e1", externalName: null, externalPhone: null };
    const staff = { fullName: "Demo Staff", employeeCode: "EMP-1", workPhone: null, employmentStatus: "ACTIVE", staffType: "NON_TEACHING", deletedAt: null as Date | null };
    expect(toCrewView({ ...base, employee: { ...staff, employmentStatus: "LEFT" } }, false).staffIneligible).toBe(true);
    expect(toCrewView({ ...base, employee: { ...staff, staffType: "TEACHING" } }, false).staffIneligible).toBe(true);
    expect(toCrewView({ ...base, employee: { ...staff, deletedAt: new Date() } }, false).staffIneligible).toBe(true);
    expect(toCrewView(row, false).staffIneligible).toBe(false);
  });
});

describe("transport settings form (O7)", () => {
  it("parses alert days, de-duplicates and sorts them descending", () => {
    expect(transportSettingsFormSchema.parse({ mandatoryDocTypes: ["INSURANCE", "FITNESS"], alertDays: "7, 30 0 7" })).toEqual({ mandatoryDocTypes: ["INSURANCE", "FITNESS"], alertDays: [30, 7, 0] });
  });
  it.each(["", "abc", "30, -1", "200", "1,2,3,4,5"])("refuses alert days %j", (alertDays) => {
    expect(transportSettingsFormSchema.safeParse({ mandatoryDocTypes: [], alertDays }).success).toBe(false);
  });
  it("OTHER can't be mandatory; unknown keys refused", () => {
    expect(transportSettingsFormSchema.safeParse({ mandatoryDocTypes: ["OTHER"], alertDays: "30" }).success).toBe(false);
    expect(transportSettingsFormSchema.safeParse({ mandatoryDocTypes: [], alertDays: "30", extra: 1 }).success).toBe(false);
  });
});

describe("transport settings: who may change them (security review 7A-M2 L-4)", () => {
  const holdsAny = (roleKey: string, key: string) => ROLES.find((r) => r.key === roleKey)!.grants.map(normalizeGrant).some((g) => g.key === key);
  for (const role of ROLES) {
    const ctx = roleCtx(role.key);
    const expected = holds(role.key, "transport.manage") || holdsAny(role.key, "settings.manage") || role.key === "SUPER_ADMIN";
    it(`${role.key}: may edit = ${expected}`, async () => {
      expect(canEditTransportSettings(ctx)).toBe(expected);
      if (!expected) {
        await expect(updateTransportSettings(ctx, { mandatoryDocTypes: [], alertDays: [30] })).rejects.toBeInstanceOf(ForbiddenError);
        await expect(transportSettingsForEditor(ctx)).rejects.toBeInstanceOf(ForbiddenError);
      }
    });
  }
  it("portal accounts never may, whatever they hold", async () => {
    const ctx = { ...customCtx([["transport.manage", "ALL"], ["settings.manage", "ALL"]]), portal: { kind: "GUARDIAN" } } as unknown as AuthContext;
    expect(canEditTransportSettings(ctx)).toBe(false);
    await expect(updateTransportSettings(ctx, { mandatoryDocTypes: [], alertDays: [30] })).rejects.toBeInstanceOf(ForbiddenError);
  });
  it("a narrower transport.manage grant does not count", () => {
    expect(canEditTransportSettings(customCtx([["transport.manage", "ASSIGNED"]]))).toBe(false);
  });
});
