import type { PermissionKey, Scope } from "@/lib/rbac/catalog";

export type NavIcon =
  | "dashboard"
  | "admissions"
  | "students"
  | "rollNumbers"
  | "academic"
  | "users"
  | "roles"
  | "settings"
  | "account"
  | "staff"
  | "leave"
  | "staffAttendance"
  | "payroll"
  | "fees"
  | "notices"
  | "transport"
  | "library"
  | "certificates"
  | "inventory"
  | "schooldocs"
  | "events"
  | "website"
  | "enquiries"
  | "assistant"
  | "reports";

export interface NavItem {
  href: string;
  label: string;
  icon: NavIcon;
  /** Shown when the user holds ANY of these permissions. Empty = every signed-in user. */
  anyOf: PermissionKey[];
  /**
   * Optional: shown only when the user's WIDEST scope for `key` is one of `scopes`. Used where a page can
   * serve only some scopes (e.g. the student directory: ALL / ASSIGNED; Parent and Student roles hold
   * student.read at CHILDREN / SELF for the future portal, which has no screen yet — no dead menu links).
   */
  scope?: { key: PermissionKey; scopes: Scope[] };
}

/** Modules appear here only once they are implemented (no placeholder links). */
export const NAV_ITEMS: NavItem[] = [
  { href: "/erp", label: "Dashboard", icon: "dashboard", anyOf: [] },
  {
    href: "/erp/admissions",
    label: "Admissions",
    icon: "admissions",
    anyOf: ["admission.read"],
  },
  {
    href: "/erp/students",
    label: "Students",
    icon: "students",
    anyOf: ["student.read"],
    scope: { key: "student.read", scopes: ["ALL", "ASSIGNED"] },
  },
  {
    href: "/erp/students/registration",
    label: "Roll numbers",
    icon: "rollNumbers",
    anyOf: ["rollnumber.generate", "rollnumber.finalize", "rollnumber.correct"],
  },
  // Staff directory: ALL readers only (SELF "my profile" arrives with M3, on the account page).
  {
    href: "/erp/hr",
    label: "Staff",
    icon: "staff",
    anyOf: ["employee.read"],
    scope: { key: "employee.read", scopes: ["ALL"] },
  },
  {
    href: "/erp/leave",
    label: "Leave",
    icon: "leave",
    anyOf: ["leave.request", "leave.approve"],
  },
  // Phase 3B M4/M5: own attendance (SELF, L9), the register (ALL), marking (HR) and the payroll summary (preparers).
  {
    href: "/erp/staff-attendance",
    label: "Staff attendance",
    icon: "staffAttendance",
    anyOf: ["attendance.employee.read", "attendance.employee.mark", "payroll.prepare"],
  },
  // Phase 3C: salary components and structures (more payroll screens follow).
  {
    href: "/erp/payroll",
    label: "Payroll",
    icon: "payroll",
    anyOf: ["payroll.read", "salary.structure.manage"],
  },
  // Phase 3C-M5 (P12): every staff member's own slips (salary.self.read SELF).
  {
    href: "/erp/payroll/my-slips",
    label: "My salary slips",
    icon: "payroll",
    anyOf: ["salary.self.read"],
  },
  // Phase 5A-M2: fee setup. fee.read at ALL only — Parent (CHILDREN) and Student (SELF) wait for the portal (FC17).
  {
    href: "/erp/fees",
    label: "Fees",
    icon: "fees",
    anyOf: ["fee.read", "fee.structure.manage"],
    scope: { key: "fee.read", scopes: ["ALL"] },
  },
  {
    href: "/erp/academic",
    label: "Classes",
    icon: "academic",
    anyOf: ["academic.read"],
  }, // every academic screen reads first; manage alone shows nothing
  // Phase 6C-M1 (P22): school notices — every staff role reads; notice.manage holders also write.
  // Phase 7A: transport — every permission is honoured at ALL only (holders of manage / assign also hold read).
  { href: "/erp/transport", label: "Transport", icon: "transport", anyOf: ["transport.read", "transport.manage", "transport.assign"], scope: { key: "transport.read", scopes: ["ALL"] } },
  // Phase 7B: library — honoured at ALL only (the Student role's library.read SELF is the 7G portal grant: no menu link).
  { href: "/erp/library", label: "Library", icon: "library", anyOf: ["library.read", "library.manage", "library.issue"], scope: { key: "library.read", scopes: ["ALL"] } },
  // Phase 7C: certificates — prepare (School Admin, Admission Officer) / issue (Principal, VP); honoured at ALL only (enforced by the pages and the service).
  { href: "/erp/certificates", label: "Certificates", icon: "certificates", anyOf: ["certificate.prepare", "certificate.issue"] },
  // Phase 7D: inventory — read (School Admin, Principal, VP), manage (School Admin), approve disposals (Principal); ALL only (pages + service).
  { href: "/erp/inventory", label: "Inventory", icon: "inventory", anyOf: ["inventory.read", "inventory.manage", "inventory.approve"] },
  // Phase 7E: institutional records (schooldoc.read / manage) and internal events (every staff account: own duties).
  { href: "/erp/school-documents", label: "School documents", icon: "schooldocs", anyOf: ["schooldoc.read", "schooldoc.manage"] },
  { href: "/erp/events", label: "Events", icon: "events", anyOf: ["event.manage", "academic.read"] },
  // Phase 7F-M4: the reports index (each report keeps its own gate; the page shows only what the user can open).
  {
    href: "/erp/reports",
    label: "Reports",
    icon: "reports",
    anyOf: ["admission.read", "certificate.prepare", "certificate.issue", "employee.read", "attendance.employee.read", "payroll.prepare", "fee.report", "payroll.read", "transport.read", "transport.manage", "transport.assign", "library.read", "library.issue", "library.manage", "inventory.read", "inventory.manage", "inventory.approve", "schooldoc.read"],
  },
  { href: "/erp/notices", label: "Notices", icon: "notices", anyOf: ["notice.read", "notice.manage"] },
  // Phase 8B-M3: the public website's content (pages, notices / news / events, downloads, gallery, menus). Staff only.
  { href: "/erp/website", label: "Website", icon: "website", anyOf: ["cms.read"] },
  // Phase 8C-M3: admission enquiries from the public website (personal data; the service also requires ALL scope).
  { href: "/erp/enquiries", label: "Enquiries", icon: "enquiries", anyOf: ["enquiry.read"] },
  // Phase 9-M1: the public school assistant's settings, information and FAQs (public content only).
  { href: "/erp/assistant", label: "Assistant", icon: "assistant", anyOf: ["chatbot.manage"] },
  { href: "/erp/users", label: "Users", icon: "users", anyOf: ["user.read"] },
  { href: "/erp/roles", label: "Roles", icon: "roles", anyOf: ["role.manage"] },
  {
    href: "/erp/settings",
    label: "Settings",
    icon: "settings",
    anyOf: ["settings.read"],
  },
  { href: "/erp/account", label: "My account", icon: "account", anyOf: [] },
];

/**
 * Items visible to a user, given a permission check and the user's widest scope per permission (the layout
 * passes `hasPermission(ctx, …)` and `scopeFor(ctx, …)`). Cosmetic only — every page and service authorizes.
 */
export function visibleNavItems(
  can: (key: PermissionKey) => boolean,
  scopeOf: (key: PermissionKey) => Scope | null,
  items: NavItem[] = NAV_ITEMS,
): NavItem[] {
  return items.filter((i) => {
    if (i.anyOf.length > 0 && !i.anyOf.some(can)) return false;
    if (i.scope) {
      const scope = can(i.scope.key) ? scopeOf(i.scope.key) : null;
      if (!scope || !i.scope.scopes.includes(scope)) return false;
    }
    return true;
  });
}

/**
 * The one item to highlight for a path: the LONGEST href that equals the path or is a parent segment of it
 * ("/erp/students/registration/x" → "Roll numbers", not also "Students"). "/erp" only matches itself.
 */
export function activeNavHref(
  pathname: string,
  items: NavItem[],
): string | null {
  let best: string | null = null;
  for (const { href } of items) {
    const match =
      href === "/erp"
        ? pathname === "/erp"
        : pathname === href || pathname.startsWith(`${href}/`);
    if (match && (best === null || href.length > best.length)) best = href;
  }
  return best;
}

/** Headings of the sidebar and the phone menu, in display order. Items keep their NAV_ITEMS order inside a group. */
const NAV_GROUPS: { label: string | null; hrefs: string[] }[] = [
  { label: null, hrefs: ["/erp"] },
  { label: "Students", hrefs: ["/erp/admissions", "/erp/enquiries", "/erp/students", "/erp/students/registration", "/erp/academic", "/erp/certificates"] },
  { label: "Staff", hrefs: ["/erp/hr", "/erp/leave", "/erp/staff-attendance", "/erp/payroll", "/erp/payroll/my-slips"] },
  { label: "Fees and reports", hrefs: ["/erp/fees", "/erp/reports"] },
  { label: "School", hrefs: ["/erp/transport", "/erp/library", "/erp/inventory", "/erp/school-documents", "/erp/events"] },
  { label: "Communication", hrefs: ["/erp/notices", "/erp/website", "/erp/assistant"] },
  { label: "Administration", hrefs: ["/erp/users", "/erp/roles", "/erp/settings", "/erp/account"] },
];

export interface NavGroup {
  label: string | null;
  items: NavItem[];
}

/** The given (already visible) items under their headings; empty groups are left out, and no item is ever dropped. */
export function groupNavItems(items: NavItem[]): NavGroup[] {
  const known = new Set(NAV_GROUPS.flatMap((g) => g.hrefs));
  const groups = NAV_GROUPS.map((g) => ({ label: g.label, items: items.filter((i) => g.hrefs.includes(i.href)) }));
  groups.push({ label: "Other", items: items.filter((i) => !known.has(i.href)) });
  return groups.filter((g) => g.items.length > 0);
}
