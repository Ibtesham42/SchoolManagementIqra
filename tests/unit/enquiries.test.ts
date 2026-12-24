import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { resetLocalLimiterForTests, RULES } from "@/lib/rate-limit";
import { normalizeGrant, ROLES } from "@/lib/rbac/catalog";
import { buildPermissionMap, type AuthContext } from "@/lib/rbac/authorize";
import { canMoveTo, checkStamp, formStamp, MAX_FORM_AGE_MS, MIN_FILL_MS } from "@/modules/enquiries/enquiries.rules";
import { enquiryAssignSchema, enquiryNoteSchema, enquiryStatusSchema, enquirySubmitSchema } from "@/modules/enquiries/enquiries.schemas";
import { submitEnquiry, type SubmitDeps } from "@/modules/enquiries/enquiries.public";
import { assignEnquiry, enquiryAccess, getEnquiry, listEnquiries, listEnquiryAssignees, saveEnquiryNote, setEnquiryStatus } from "@/modules/enquiries/enquiries.service";
import { isStaffKey, staffNotificationPermission } from "@/modules/notifications/notifications.staff";
import { NAV_ITEMS } from "@/components/erp/nav-items";

/** Phase 8C-M3 — admission enquiries: bot protection, validation, submit order, RBAC. Offline; no database. */
const ROOT = join(__dirname, "..", "..");
const read = (...p: string[]) => readFileSync(join(ROOT, ...p), "utf8");
const T0 = Date.UTC(2026, 11, 17, 6, 0, 0);

const valid = { guardianName: "Asha Demo", phone: "+91 90000 00000", email: "", childName: "Ravi Demo", classSought: "Class 1", message: "" };

describe("signed stamp and honeypot (P8-O9)", () => {
  it("a genuine stamp passes after the minimum fill time and before the maximum age", () => {
    const s = formStamp(T0);
    expect(checkStamp(s, T0 + MIN_FILL_MS)).toBe("ok");
    expect(checkStamp(s, T0 + MIN_FILL_MS - 1)).toBe("too_fast");
    expect(checkStamp(s, T0 + MAX_FORM_AGE_MS)).toBe("ok");
    expect(checkStamp(s, T0 + MAX_FORM_AGE_MS + 1)).toBe("expired");
  });

  it("forged, altered, future or malformed stamps are invalid", () => {
    const s = formStamp(T0);
    const [ms, sig] = s.split(".");
    expect(checkStamp(`${Number(ms) - 60_000}.${sig}`, T0 + 10_000)).toBe("invalid"); // time moved back, signature kept
    expect(checkStamp(`${ms}.${"0".repeat(32)}`, T0 + 10_000)).toBe("invalid");
    expect(checkStamp(formStamp(T0 + 60_000), T0)).toBe("invalid"); // from the future
    for (const bad of [undefined, null, 42, "", "abc", `${ms}.${sig}x`, `${ms}`, "x".repeat(65)]) expect(checkStamp(bad, T0 + 10_000)).toBe("invalid");
  });
});

describe("validation (strict)", () => {
  it("accepts the form; empty optional fields become undefined", () => {
    const r = enquirySubmitSchema.safeParse(valid);
    expect(r.success && r.data).toEqual({ guardianName: "Asha Demo", phone: "+91 90000 00000", childName: "Ravi Demo", classSought: "Class 1" });
  });

  it("refuses bad phones, emails, control characters, over-long text and unknown fields", () => {
    for (const phone of ["12345", "abc1234567", "+91 9000-0000-0000-0000", "9".repeat(16), "90000<00000"]) expect(enquirySubmitSchema.safeParse({ ...valid, phone }).success, phone).toBe(false);
    expect(enquirySubmitSchema.safeParse({ ...valid, email: "not-an-email" }).success).toBe(false);
    expect(enquirySubmitSchema.safeParse({ ...valid, guardianName: "A\u0000B" }).success).toBe(false);
    expect(enquirySubmitSchema.safeParse({ ...valid, childName: "x".repeat(101) }).success).toBe(false);
    expect(enquirySubmitSchema.safeParse({ ...valid, message: "x".repeat(1001) }).success).toBe(false);
    expect(enquirySubmitSchema.safeParse({ ...valid, guardianName: "   " }).success).toBe(false);
    expect(enquirySubmitSchema.safeParse({ ...valid, status: "CLOSED" }).success).toBe(false);
    // Line breaks are fine in the message only.
    expect(enquirySubmitSchema.safeParse({ ...valid, message: "Line 1\nLine 2" }).success).toBe(true);
    expect(enquirySubmitSchema.safeParse({ ...valid, classSought: "Class\n1" }).success).toBe(false);
  });

  it("inbox inputs are strict too", () => {
    expect(enquiryStatusSchema.safeParse({ id: "abc", version: "1", status: "CLOSED" }).success).toBe(true);
    expect(enquiryStatusSchema.safeParse({ id: "abc", version: "0", status: "CLOSED" }).success).toBe(false);
    expect(enquiryStatusSchema.safeParse({ id: "abc", version: "1", status: "DELETED" }).success).toBe(false);
    expect(enquiryAssignSchema.safeParse({ id: "abc", version: 1, assigneeId: "" }).success).toBe(true);
    expect(enquiryAssignSchema.safeParse({ id: "abc", version: 1, assigneeId: "x'; drop" }).success).toBe(false);
    expect(enquiryNoteSchema.safeParse({ id: "abc", version: 1, note: "x".repeat(1001) }).success).toBe(false);
    expect(enquiryNoteSchema.safeParse({ id: "ABC", version: 1 }).success).toBe(false);
  });

  it("status moves: new → contacted / closed, contacted → closed, closed → contacted (reopen); nothing back to new", () => {
    expect([canMoveTo("NEW", "CONTACTED"), canMoveTo("NEW", "CLOSED"), canMoveTo("CONTACTED", "CLOSED"), canMoveTo("CLOSED", "CONTACTED")]).toEqual([true, true, true, true]);
    expect([canMoveTo("CONTACTED", "NEW"), canMoveTo("CLOSED", "NEW"), canMoveTo("NEW", "NEW")]).toEqual([false, false, false]);
  });
});

describe("submit order: no database until the checks pass", () => {
  // Stand-ins for the database steps (no Prisma mock): they record whether the database would have been reached.
  const deps = (over: Partial<SubmitDeps> = {}) => {
    const d = { now: () => T0 + 10_000, dbLimit: vi.fn(async (_ip: string) => true), store: vi.fn(async (_input: unknown, _ip: string) => "enq1"), notify: vi.fn(async (_id: string) => undefined) };
    return Object.assign(d, over) as typeof d & SubmitDeps;
  };
  const form = (over: Record<string, unknown> = {}) => ({ ...valid, website: "", formStamp: formStamp(T0), ...over });
  beforeEach(() => resetLocalLimiterForTests());

  it("stores a valid enquiry, then notifies", async () => {
    const d = deps();
    expect(await submitEnquiry(form(), "ip1", d)).toEqual({ status: "ok" });
    expect(d.store).toHaveBeenCalledTimes(1);
    expect(d.store.mock.calls[0]).toEqual([{ guardianName: "Asha Demo", phone: "+91 90000 00000", childName: "Ravi Demo", classSought: "Class 1" }, "ip1"]);
    expect(d.notify).toHaveBeenCalledWith("enq1");
  });

  it("honeypot filled → the same thank-you; sent too fast → 'please wait' (KI-127); nothing stored, no database", async () => {
    for (const [f, status] of [[form({ website: "http://spam.test" }), "ok"], [form({ formStamp: formStamp(T0 + 9_000) }), "too_fast"]] as const) {
      const d = deps();
      expect(await submitEnquiry(f, "ip1", d)).toEqual({ status });
      expect(d.dbLimit).not.toHaveBeenCalled();
      expect(d.store).not.toHaveBeenCalled();
      expect(d.notify).not.toHaveBeenCalled();
    }
  });

  it("missing, forged or old stamp → reload message, nothing stored", async () => {
    for (const f of [form({ formStamp: undefined }), form({ formStamp: "1.2" }), form({ formStamp: formStamp(T0 - MAX_FORM_AGE_MS - 1) })]) {
      const d = deps();
      expect(await submitEnquiry(f, "ip1", d)).toEqual({ status: "expired" });
      expect(d.store).not.toHaveBeenCalled();
    }
  });

  it("invalid fields → field messages, before the DB bucket is spent; unknown fields are refused without naming them", async () => {
    const d = deps();
    const r = await submitEnquiry(form({ phone: "12", extra: "x" }), "ip1", d);
    expect(r.status).toBe("invalid");
    if (r.status === "invalid") {
      expect(r.fieldErrors.phone).toBe("Enter a valid phone number.");
      expect(Object.keys(r.fieldErrors)).not.toContain("extra");
    }
    expect(d.dbLimit).not.toHaveBeenCalled();
    expect(d.store).not.toHaveBeenCalled();
  });

  it("the in-process limit per IP stops a flood before the database", async () => {
    const d = deps({ dbLimit: vi.fn(async () => true) });
    const limit = RULES.enquiryPerIpLocal.limit;
    for (let i = 0; i < limit; i++) expect((await submitEnquiry(form(), "ip-flood", d)).status).toBe("ok");
    expect(await submitEnquiry(form(), "ip-flood", d)).toEqual({ status: "rate_limited" });
    expect(d.store).toHaveBeenCalledTimes(limit);
    // Another visitor is unaffected.
    expect((await submitEnquiry(form(), "ip-other", d)).status).toBe("ok");
  });

  it("the DB bucket refuses → rate limited, nothing stored", async () => {
    const d = deps({ dbLimit: vi.fn(async () => false) });
    expect(await submitEnquiry(form(), "ip1", d)).toEqual({ status: "rate_limited" });
    expect(d.store).not.toHaveBeenCalled();
  });

  it("a failed store answers 'unavailable'; a failed alert still answers ok (the enquiry is saved)", async () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect(await submitEnquiry(form(), "ip1", deps({ store: vi.fn(async () => { throw new Error("db down"); }) }))).toEqual({ status: "unavailable" });
    expect(await submitEnquiry(form(), "ip2", deps({ notify: vi.fn(async () => { throw new Error("x"); }) }))).toEqual({ status: "ok" });
    quiet.mockRestore();
  });
});

describe("RBAC (table-driven over every role)", () => {
  const ctxOf = (roleKey: string, extra: Partial<AuthContext> = {}): AuthContext => {
    const role = ROLES.find((r) => r.key === roleKey)!;
    const rows = role.grants.map(normalizeGrant).map((g) => ({ roleKey, isSystem: false, permissionKey: g.key, scope: g.scope }));
    return { userId: "u", username: "u", displayName: "u", roleKeys: [roleKey], isSuperAdmin: roleKey === "SUPER_ADMIN", permissions: buildPermissionMap(rows), sessionId: "s", portal: null, mustChangePassword: false, ...extra } as AuthContext;
  };
  const holds = (roleKey: string, key: string) => roleKey === "SUPER_ADMIN" || ROLES.find((r) => r.key === roleKey)!.grants.some((g) => normalizeGrant(g).key === key && normalizeGrant(g).scope === "ALL");

  it("read = enquiry.read at ALL; manage = read + enquiry.manage at ALL", () => {
    for (const r of ROLES) {
      const a = enquiryAccess(ctxOf(r.key));
      expect(a.read, r.key).toBe(holds(r.key, "enquiry.read"));
      expect(a.manage, r.key).toBe(holds(r.key, "enquiry.read") && holds(r.key, "enquiry.manage"));
    }
    // The approved plan's holders (PHASE_8_PLAN §1).
    expect(enquiryAccess(ctxOf("ADMISSION_OFFICER"))).toEqual({ read: true, manage: true });
    expect(enquiryAccess(ctxOf("PRINCIPAL"))).toEqual({ read: true, manage: false });
    expect(enquiryAccess(ctxOf("TEACHER"))).toEqual({ read: false, manage: false });
  });

  it("portal accounts and a pending password change get nothing, even with the grants", () => {
    expect(enquiryAccess(ctxOf("SCHOOL_ADMIN", { portal: { kind: "GUARDIAN" } as AuthContext["portal"] }))).toEqual({ read: false, manage: false });
    expect(enquiryAccess(ctxOf("SUPER_ADMIN", { mustChangePassword: true }))).toEqual({ read: false, manage: false });
  });

  it("every service function refuses before the database for roles without the permission", async () => {
    for (const r of ROLES.filter((x) => !holds(x.key, "enquiry.read"))) {
      const c = ctxOf(r.key);
      await expect(listEnquiries(c, {}), r.key).rejects.toThrow(/permission|not allowed|forbidden/i);
      await expect(getEnquiry(c, "abc"), r.key).rejects.toThrow(/permission|not allowed|forbidden/i);
    }
    for (const r of ROLES.filter((x) => !(holds(x.key, "enquiry.read") && holds(x.key, "enquiry.manage")))) {
      const c = ctxOf(r.key);
      await expect(setEnquiryStatus(c, { id: "abc", version: 1, status: "CLOSED" }), r.key).rejects.toThrow(/permission|not allowed|forbidden/i);
      await expect(assignEnquiry(c, { id: "abc", version: 1, assigneeId: "" }), r.key).rejects.toThrow(/permission|not allowed|forbidden/i);
      await expect(saveEnquiryNote(c, { id: "abc", version: 1, note: "x" }), r.key).rejects.toThrow(/permission|not allowed|forbidden/i);
      await expect(listEnquiryAssignees(c), r.key).rejects.toThrow(/permission|not allowed|forbidden/i);
    }
  });

  it("the inbox alert is a staff key gated by enquiry.manage; the menu item needs enquiry.read", () => {
    expect(staffNotificationPermission("enquiry:abc")).toBe("enquiry.manage");
    expect(isStaffKey("enquiry:abc")).toBe(true);
    expect(isStaffKey("enquiry:")).toBe(false);
    expect(NAV_ITEMS.find((n) => n.href === "/erp/enquiries")?.anyOf).toEqual(["enquiry.read"]);
  });
});

describe("source checks", () => {
  it("audit rows never carry names, phone numbers, emails, messages or note text", () => {
    const svc = read("src", "modules", "enquiries", "enquiries.service.ts") + read("src", "modules", "enquiries", "enquiries.public.ts");
    const audits = svc.match(/audit\(tx,[^;]*;/g) ?? [];
    expect(audits.length).toBe(4);
    // The pattern itself catches a leak of the note text or a personal field.
    for (const leak of ["after: { note }", "after: { note: input.note }", "after: { phone: e.phone }", "before: { childName }"]) expect(leak).toMatch(/guardianName|childName|phone|email|message|input\.note|e\.note|[{,]\s*note\s*[,}:]/);
    for (const a of audits) expect(a, a).not.toMatch(/guardianName|childName|phone|email|message|input\.note|e\.note|[{,]\s*note\s*[,}:]/);
  });

  it("the alert carries no personal data and links into the ERP", () => {
    const pub = read("src", "modules", "enquiries", "enquiries.public.ts");
    const alert = pub.slice(pub.indexOf("deliverStaff("));
    expect(alert).toMatch(/link: `\/erp\/enquiries\/\$\{enquiryId\}`/);
    expect(alert.slice(0, alert.indexOf("));"))).not.toMatch(/guardianName|childName|phone|email/);
  });

  it("the honeypot is hidden from people and assistive technology; the page signs a fresh stamp", () => {
    const f = read("src", "app", "(public)", "admissions", "enquiry-form.tsx");
    expect(f).toMatch(/aria-hidden="true"/);
    expect(f).toMatch(/name="website" tabIndex=\{-1\}/);
    expect(f).toMatch(/name="formStamp"/);
    // Both pages that show the form sign a stamp on every render.
    for (const page of ["admissions", "contact"]) expect(read("src", "app", "(public)", page, "page.tsx"), page).toMatch(/<EnquirySection [^>]*stamp=\{formStamp\(\)\}/);
    expect(read("src", "app", "(public)", "admissions", "enquiry-section.tsx")).toContain("<EnquiryForm stamp={stamp} />");
  });

  it("no retention purge is wired up yet (P8-O4: criteria to the owner first)", () => {
    for (const f of ["enquiries.service.ts", "enquiries.public.ts"]) expect(read("src", "modules", "enquiries", f)).not.toMatch(/admissionEnquiry\.delete|DELETE FROM admission_enquiry/);
    expect(read("src", "app", "api", "cron", "cleanup", "route.ts")).not.toMatch(/enquir/i);
  });
});

describe("8C security review L-1: school-wide daily ceiling", () => {
  it("is a database bucket of 200 a day, checked only after the per-IP bucket allows", () => {
    expect(RULES.enquiryGlobalDaily).toEqual({ name: "enquiry:all", limit: 200, windowSeconds: 86_400 });
    const src = readFileSync(join(ROOT, "src", "modules", "enquiries", "enquiries.public.ts"), "utf8");
    expect(src).toMatch(/\(await hit\(RULES\.publicForm, ipHash\)\)\.allowed && \(await hit\(RULES\.enquiryGlobalDaily, "all"\)\)\.allowed/);
  });
});
