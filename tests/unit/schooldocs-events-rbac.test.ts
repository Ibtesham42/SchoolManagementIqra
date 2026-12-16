import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ForbiddenError } from "@/lib/errors";
import { buildPermissionMap, type AuthContext } from "@/lib/rbac/authorize";
import { normalizeGrant, ROLES } from "@/lib/rbac/catalog";
import { UPLOAD_RULES } from "@/lib/storage/upload-rules";
import { canListEvents, canManageEvents, ownEmployeeId } from "@/modules/events/events.policy";
import { assignDutySchema, cancelEventSchema, createEventSchema } from "@/modules/events/events.schemas";
import { assignDuty, cancelEvent, createEvent, eventStaffOptions, getEvent, listEvents, myDuties, removeDuty, updateEvent } from "@/modules/events/events.service";
import { isStaffKey, staffNotificationPermission, staffRowVisible, STAFF_PERSONAL_KEYS } from "@/modules/notifications/notifications.staff";
import { canManageSchoolDocs, canReadSchoolDocs, seesConfidential } from "@/modules/schooldocs/schooldocs.policy";
import { schoolDocumentFieldsSchema } from "@/modules/schooldocs/schooldocs.schemas";
import { archiveSchoolDocument, getSchoolDocument, listExpiringSchoolDocuments, listSchoolDocuments, readSchoolDocumentFile, removeSchoolDocument } from "@/modules/schooldocs/schooldocs.service";

/** Phase 7E — school documents and internal events: role gates (refused before any database access), inputs, staff-only. */
function roleCtx(roleKey: string, extra: Partial<AuthContext> = {}): AuthContext {
  const role = ROLES.find((r) => r.key === roleKey)!;
  const rows = role.grants.map(normalizeGrant).map((g) => ({ roleKey, isSystem: !!role.isSystem, permissionKey: g.key, scope: g.scope }));
  return { userId: "u", username: "u", displayName: "U", roleKeys: [roleKey], sessionId: "s", isSuperAdmin: roleKey === "SUPER_ADMIN", permissions: buildPermissionMap(rows), ...extra };
}
const portal = { portal: { kind: "PARENT", guardianId: "g" } as unknown as AuthContext["portal"] };

const SD_READ = ["SUPER_ADMIN", "SCHOOL_ADMIN", "PRINCIPAL"];
const SD_MANAGE = ["SUPER_ADMIN", "SCHOOL_ADMIN"];
const EV_MANAGE = ["SUPER_ADMIN", "SCHOOL_ADMIN", "PRINCIPAL"];
const event = { title: "Annual sports day", kind: "SPORTS" as const, startsOn: "2099-01-10", endsOn: "2099-01-10", startTime: null, endTime: null, venue: null, details: null, inChargeEmployeeId: null };

describe("school documents roles (O27, O34)", () => {
  it.each(ROLES.map((r) => r.key))("%s", (key) => {
    const c = roleCtx(key);
    expect(canReadSchoolDocs(c)).toBe(SD_READ.includes(key));
    expect(canManageSchoolDocs(c)).toBe(SD_MANAGE.includes(key));
    expect(seesConfidential(c)).toBe(SD_MANAGE.includes(key));
  });

  it("a portal account never reads or manages", () => {
    const c = roleCtx("SUPER_ADMIN", portal);
    expect(canReadSchoolDocs(c) || canManageSchoolDocs(c)).toBe(false);
  });

  it("refuses non-readers / non-managers before touching the database", async () => {
    for (const key of ROLES.map((r) => r.key).filter((k) => !SD_READ.includes(k))) {
      const c = roleCtx(key);
      await expect(listSchoolDocuments(c, { q: "", category: "", status: "CURRENT", page: 1 })).rejects.toBeInstanceOf(ForbiddenError);
      await expect(listExpiringSchoolDocuments(c)).rejects.toBeInstanceOf(ForbiddenError);
      await expect(getSchoolDocument(c, "x")).rejects.toBeInstanceOf(ForbiddenError);
      await expect(readSchoolDocumentFile(c, "x")).rejects.toBeInstanceOf(ForbiddenError);
    }
    for (const key of ROLES.map((r) => r.key).filter((k) => !SD_MANAGE.includes(k))) {
      const c = roleCtx(key);
      await expect(archiveSchoolDocument(c, { id: "x", version: 1 })).rejects.toBeInstanceOf(ForbiddenError);
      await expect(removeSchoolDocument(c, { id: "x", version: 1, reason: "mistake" })).rejects.toBeInstanceOf(ForbiddenError);
    }
  });

  it("upload rule: private, manage uploads, read downloads (the service adds the confidential check)", () => {
    expect(UPLOAD_RULES["school.document"]).toMatchObject({ visibility: "PRIVATE", uploadPermission: "schooldoc.manage", readPermission: "schooldoc.read", ownerType: "SchoolDocument" });
    expect(UPLOAD_RULES["school.document"]).not.toHaveProperty("portalReadPermission");
  });

  it("fields: OTHER needs a label (dropped otherwise); expiry not before the start; checkbox → boolean; strict", () => {
    const base = { category: "NOC", title: "Fire safety NOC", label: "", referenceNo: "", authority: "", issuedOn: "2026-01-01", validFrom: "", expiresOn: "2027-01-01", confidential: "", supersedesId: "" };
    const ok = schoolDocumentFieldsSchema.safeParse({ ...base, label: "ignored" });
    expect(ok.success && ok.data).toMatchObject({ label: null, confidential: false, supersedesId: null, validFrom: null });
    expect(schoolDocumentFieldsSchema.safeParse({ ...base, category: "OTHER" }).success).toBe(false);
    expect(schoolDocumentFieldsSchema.safeParse({ ...base, expiresOn: "2025-12-31" }).success).toBe(false);
    expect(schoolDocumentFieldsSchema.safeParse({ ...base, confidential: "on" }).data?.confidential).toBe(true);
    expect(schoolDocumentFieldsSchema.safeParse({ ...base, extra: "x" }).success).toBe(false);
  });
});

describe("internal events roles (O28, ADR-057)", () => {
  it.each(ROLES.map((r) => r.key))("%s manage", (key) => {
    expect(canManageEvents(roleCtx(key))).toBe(EV_MANAGE.includes(key));
  });

  it("listing needs event.manage or academic.read at ALL: Teacher (assigned scope) and portal accounts can't list", () => {
    expect(canListEvents(roleCtx("PRINCIPAL"))).toBe(true);
    expect(canListEvents(roleCtx("TEACHER"))).toBe(false);
    expect(canListEvents(roleCtx("PARENT"))).toBe(false);
    expect(canListEvents(roleCtx("SUPER_ADMIN", portal))).toBe(false);
  });

  it("own duties: a linked staff account only — not portal, not unlinked, not before the password change", () => {
    expect(ownEmployeeId(roleCtx("TEACHER", { employeeId: "e1" }))).toBe("e1");
    expect(ownEmployeeId(roleCtx("TEACHER"))).toBeNull();
    expect(ownEmployeeId(roleCtx("TEACHER", { employeeId: "e1", mustChangePassword: true }))).toBeNull();
    expect(ownEmployeeId(roleCtx("PARENT", { ...portal, employeeId: "e1" }))).toBeNull();
  });

  it("refuses non-managers before touching the database; an unlinked non-lister can't open an event", async () => {
    for (const key of ROLES.map((r) => r.key).filter((k) => !EV_MANAGE.includes(k))) {
      const c = roleCtx(key);
      await expect(createEvent(c, event)).rejects.toBeInstanceOf(ForbiddenError);
      await expect(updateEvent(c, { ...event, id: "x", version: 1 })).rejects.toBeInstanceOf(ForbiddenError);
      await expect(cancelEvent(c, { id: "x", version: 1, reason: "rain" })).rejects.toBeInstanceOf(ForbiddenError);
      await expect(assignDuty(c, { eventId: "x", employeeId: "e", duty: "Gate" })).rejects.toBeInstanceOf(ForbiddenError);
      await expect(removeDuty(c, { eventId: "x", employeeId: "e" })).rejects.toBeInstanceOf(ForbiddenError);
      await expect(eventStaffOptions(c)).rejects.toBeInstanceOf(ForbiddenError);
    }
    await expect(listEvents(roleCtx("TEACHER"), { when: "upcoming", page: 1 })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(getEvent(roleCtx("TEACHER"), "x")).rejects.toBeInstanceOf(ForbiddenError);
    await expect(myDuties(roleCtx("PARENT", portal))).resolves.toEqual([]);
  });

  it("inputs: end defaults to the start; order and HH:MM checked; reason and duty text required", () => {
    const f = { title: "PTM", kind: "PTM", startsOn: "2099-02-01", endsOn: "", startTime: "", endTime: "", venue: "", details: "", inChargeEmployeeId: "" };
    expect(createEventSchema.safeParse(f).data).toMatchObject({ endsOn: "2099-02-01", startTime: null, inChargeEmployeeId: null });
    expect(createEventSchema.safeParse({ ...f, endsOn: "2099-01-31" }).success).toBe(false);
    expect(createEventSchema.safeParse({ ...f, startTime: "10:00", endTime: "09:00" }).success).toBe(false);
    expect(createEventSchema.safeParse({ ...f, startTime: "25:00" }).success).toBe(false);
    expect(cancelEventSchema.safeParse({ id: "x", version: "1", reason: "" }).success).toBe(false);
    expect(assignDutySchema.safeParse({ eventId: "x", employeeId: "e", duty: " " }).success).toBe(false);
  });

  it("duty notices: a personal staff key (no permission), never a portal key", () => {
    expect(STAFF_PERSONAL_KEYS.has("duty")).toBe(true);
    expect(isStaffKey("duty:emp1:ev1:123")).toBe(true);
    expect(isStaffKey("duty:")).toBe(false);
    expect(staffNotificationPermission("duty:ev1:emp1:1")).toBeNull();
    expect(staffNotificationPermission("schooldoc:2026-12-15")).toBe("schooldoc.manage");
  });

  it("a duty row is visible only to the account linked to the employee named in the key (review 7E L1)", () => {
    const key = "duty:emp1:ev1:123";
    expect(staffRowVisible(roleCtx("TEACHER", { employeeId: "emp1" }), key)).toBe(true);
    expect(staffRowVisible(roleCtx("TEACHER", { employeeId: "emp1" }), "duty:emp1:ev1:cancel")).toBe(true);
    expect(staffRowVisible(roleCtx("TEACHER", { employeeId: "emp2" }), key)).toBe(false); // re-linked account
    expect(staffRowVisible(roleCtx("TEACHER"), key)).toBe(false);
    expect(staffRowVisible(roleCtx("TEACHER", { employeeId: "emp1", mustChangePassword: true }), key)).toBe(false);
    expect(staffRowVisible(roleCtx("SUPER_ADMIN", { ...portal, employeeId: "emp1" }), key)).toBe(false);
    // Permission prefixes are unchanged: an employee link alone shows nothing else.
    expect(staffRowVisible(roleCtx("TEACHER", { employeeId: "emp1" }), "schooldoc:2026-12-15")).toBe(false);
  });

  it("schooldoc.manage is honoured only together with schooldoc.read (review 7E L3)", () => {
    const c = roleCtx("SCHOOL_ADMIN");
    const manageOnly: AuthContext = { ...c, permissions: buildPermissionMap([{ roleKey: "X", isSystem: false, permissionKey: "schooldoc.manage", scope: "ALL" }]) };
    expect(canManageSchoolDocs(manageOnly)).toBe(false);
    expect(canReadSchoolDocs(manageOnly)).toBe(false);
  });

  it("staff-only by construction: nothing under the portal imports the events or schooldocs modules", () => {
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const n of readdirSync(dir)) {
        const p = join(dir, n);
        if (statSync(p).isDirectory()) walk(p);
        else if (/\.tsx?$/.test(n)) files.push(p);
      }
    };
    walk(join(process.cwd(), "src", "app", "portal"));
    expect(files.length).toBeGreaterThan(0);
    for (const f of files) expect(readFileSync(f, "utf8")).not.toMatch(/@\/modules\/(events|schooldocs)\//);
  });
});
