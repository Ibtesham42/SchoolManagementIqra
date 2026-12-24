import { beforeEach, describe, expect, it, vi } from "vitest";
import { groupNavItems, NAV_ITEMS } from "@/components/erp/nav-items";
import type { AuthContext } from "@/lib/rbac/authorize";
import { normalizeGrant, ROLES, type PermissionKey, type Scope } from "@/lib/rbac/catalog";

const calls = {
  students: vi.fn(async () => ({ ACTIVE: 0, TRANSFERRED: 0, GRADUATED: 0, WITHDRAWN: 0 })),
  options: vi.fn(async () => ({ sessions: [] as { id: string }[], classes: [] as { id: string }[], sections: [], currentSessionId: null })),
  staff: vi.fn(async () => 0),
  applications: vi.fn(async () => ({ DRAFT: 2, SUBMITTED: 3, UNDER_REVIEW: 1, APPROVED: 9, REJECTED: 4 })),
  enquiries: vi.fn(async () => ({ byStatus: { NEW: 5, CONTACTED: 1, CLOSED: 0 } })),
};
vi.mock("@/lib/db", () => ({ prisma: {} }));
vi.mock("@/modules/students/students.service", async () => {
  const { hasPermission, scopeFor } = await import("@/lib/rbac/authorize");
  return {
    canBrowseStudents: (c: AuthContext) => hasPermission(c, "student.read") && ["ALL", "ASSIGNED"].includes(scopeFor(c, "student.read") ?? ""),
    countStudentsByStatus: () => calls.students(),
    studentFilterOptions: () => calls.options(),
  };
});
vi.mock("@/modules/hr/hr-dashboard.service", () => ({ countCurrentStaff: () => calls.staff() }));
vi.mock("@/modules/admissions/admissions.service", () => ({ countApplicationsByStatus: () => calls.applications() }));
vi.mock("@/modules/enquiries/enquiries.service", () => ({ listEnquiries: () => calls.enquiries() }));
vi.mock("@/modules/settings/settings.public", () => ({ getSchoolProfilePublic: async () => ({ name: "Demo Public School" }) }));

function ctxFor(roleKey: string): AuthContext {
  const permissions = new Map<PermissionKey, Set<Scope>>();
  for (const g of ROLES.find((r) => r.key === roleKey)!.grants) {
    const { key, scope } = normalizeGrant(g);
    permissions.set(key, (permissions.get(key) ?? new Set<Scope>()).add(scope));
  }
  return { userId: "u1", username: "demo", displayName: "Demo", roleKeys: [roleKey], isSuperAdmin: false, permissions, sessionId: "s1", mustChangePassword: false };
}
const summary = async (role: string) => (await import("@/modules/system/dashboard.service")).getDashboardSummary(ctxFor(role));

beforeEach(() => Object.values(calls).forEach((c) => c.mockClear()));

describe("ERP home page numbers", () => {
  it("School Admin: every number, and the setup steps of an empty school", async () => {
    const s = await summary("SCHOOL_ADMIN");
    expect(s).toMatchObject({ students: { active: 0, ownSectionsOnly: false }, staff: 0, applications: { waiting: 4, drafts: 2 }, newEnquiries: 5 });
    expect(s.setup).toEqual({ schoolDetails: false, session: false, classes: false, staff: false, students: false });
  });
  it("the setup steps disappear once there are staff and students, without extra queries", async () => {
    calls.students.mockResolvedValueOnce({ ACTIVE: 12, TRANSFERRED: 0, GRADUATED: 0, WITHDRAWN: 0 });
    calls.staff.mockResolvedValueOnce(4);
    expect((await summary("SCHOOL_ADMIN")).setup).toBeNull();
    expect(calls.options).not.toHaveBeenCalled();
  });
  it("Teacher: no staff, application or enquiry numbers are asked for, and no setup steps", async () => {
    const s = await summary("TEACHER");
    expect(s).toMatchObject({ staff: null, applications: null, newEnquiries: null, setup: null });
    expect(calls.staff).not.toHaveBeenCalled();
    expect(calls.applications).not.toHaveBeenCalled();
    expect(calls.enquiries).not.toHaveBeenCalled();
  });
  it.each(["PARENT", "STUDENT"])("%s gets nothing", async (role) => {
    expect(await summary(role)).toEqual({ students: null, staff: null, applications: null, newEnquiries: null, setup: null });
  });
});

describe("grouped menu", () => {
  it("shows every item exactly once, each under a named heading", () => {
    const groups = groupNavItems(NAV_ITEMS);
    expect(groups.flatMap((g) => g.items.map((i) => i.href)).sort()).toEqual(NAV_ITEMS.map((i) => i.href).sort());
    expect(groups.map((g) => g.label)).not.toContain("Other");
  });
  it("leaves out empty groups and never drops an unknown item", () => {
    expect(groupNavItems(NAV_ITEMS.slice(0, 1))).toHaveLength(1);
    expect(groupNavItems([{ href: "/erp/new-module", label: "New", icon: "reports", anyOf: [] }])[0].label).toBe("Other");
  });
});
