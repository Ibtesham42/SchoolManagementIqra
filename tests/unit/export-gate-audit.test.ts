import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { ForbiddenError } from "@/lib/errors";
import { buildPermissionMap, hasPermission, scopeFor, type AuthContext } from "@/lib/rbac/authorize";
import { ALLOWED_SCOPES, normalizeGrant, ROLES, type PermissionKey, type Scope } from "@/lib/rbac/catalog";
import { exportCertificateRegister } from "@/modules/certificates/certificates.service";
import { exportFeeReport } from "@/modules/fees/reports.service";
import { exportEmployeeRows } from "@/modules/hr/employees.service";
import { exportPayrollAttendanceSummary } from "@/modules/hr/staff-attendance.service";
import { exportLibraryReport } from "@/modules/library/library-reports.service";
import { exportRunRegister } from "@/modules/payroll/reports.service";
import { exportStudentRows } from "@/modules/students/students.service";
import { exportTransportReport } from "@/modules/transport/transport-reports.service";

/**
 * Phase 7F-M4 — export gate audit (PHASE_7_PLAN §2.6, §11). Every CSV export route under /api/v1 is enumerated from the
 * file system; each must be a same-origin, rate-limited POST that calls exactly the service listed here, and each service
 * must refuse — before any database access — every caller without `export.run` AND the export's domain read at ALL.
 * A new export route fails this suite until it gets a row (with its exact expected exporters).
 */
function ctxOf(grants: { key: PermissionKey; scope: Scope }[], extra: Partial<AuthContext> = {}): AuthContext {
  const rows = grants.map((g) => ({ roleKey: "X", isSystem: false, permissionKey: g.key, scope: g.scope }));
  return { userId: "u", username: "u", displayName: "U", roleKeys: ["X"], sessionId: "s", isSuperAdmin: false, permissions: buildPermissionMap(rows), ...extra };
}
function roleCtx(roleKey: string): AuthContext {
  const role = ROLES.find((r) => r.key === roleKey)!;
  const rows = role.grants.map(normalizeGrant).map((g) => ({ roleKey, isSystem: !!role.isSystem, permissionKey: g.key, scope: g.scope }));
  return { userId: "u", username: "u", displayName: "U", roleKeys: [roleKey], sessionId: "s", isSuperAdmin: roleKey === "SUPER_ADMIN", permissions: buildPermissionMap(rows) };
}
const all = (c: AuthContext, k: PermissionKey) => hasPermission(c, k) && scopeFor(c, k) === "ALL";

interface ExportRow {
  route: string;
  service: string;
  call: (c: AuthContext) => Promise<unknown>;
  /** The domain read(s): passing needs export.run AND (any of these at ALL). */
  domain: PermissionKey[];
  /** Exactly the seeded roles that may export it. */
  exporters: string[];
}

const EXPORTS: ExportRow[] = [
  { route: "employees/export", service: "exportEmployeeRows", call: (c) => exportEmployeeRows(c, {} as never), domain: ["employee.read"], exporters: ["SUPER_ADMIN", "SCHOOL_ADMIN", "HR_MANAGER"] },
  { route: "fees/reports/[name]/export", service: "exportFeeReport", call: (c) => exportFeeReport(c, { report: "collection" } as never), domain: ["fee.report"], exporters: ["SUPER_ADMIN", "ACCOUNTANT"] },
  { route: "library/reports/[name]/export", service: "exportLibraryReport", call: (c) => exportLibraryReport(c, { report: "accession", from: "", to: "" }), domain: ["library.read", "library.issue", "library.manage"], exporters: ["SUPER_ADMIN", "SCHOOL_ADMIN"] },
  { route: "payroll/runs/[id]/export", service: "exportRunRegister", call: (c) => exportRunRegister(c, "x"), domain: ["payroll.read"], exporters: ["SUPER_ADMIN", "ACCOUNTANT", "HR_MANAGER"] },
  {
    route: "staff-attendance/summary/export",
    service: "exportPayrollAttendanceSummary",
    call: (c) => exportPayrollAttendanceSummary(c, { month: "2026-11", departmentId: "" } as never),
    domain: ["attendance.employee.read", "payroll.prepare"],
    exporters: ["SUPER_ADMIN", "SCHOOL_ADMIN", "ACCOUNTANT", "HR_MANAGER"],
  },
  { route: "students/export", service: "exportStudentRows", call: (c) => exportStudentRows(c, {} as never), domain: ["admission.read"], exporters: ["SUPER_ADMIN", "SCHOOL_ADMIN"] },
  {
    route: "transport/reports/[name]/export",
    service: "exportTransportReport",
    call: (c) => exportTransportReport(c, { report: "route-roster", academicSessionId: "x" } as never),
    domain: ["transport.read", "transport.manage", "transport.assign"],
    exporters: ["SUPER_ADMIN", "SCHOOL_ADMIN", "ACCOUNTANT", "TRANSPORT_MANAGER"],
  },
  { route: "certificates/export", service: "exportCertificateRegister", call: (c) => exportCertificateRegister(c, { type: "", status: "", q: "" }), domain: ["certificate.issue", "certificate.prepare"], exporters: ["SUPER_ADMIN", "SCHOOL_ADMIN"] },
];

const API = join(process.cwd(), "src", "app", "api", "v1");
function exportRoutes(): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const n of readdirSync(dir)) {
      const p = join(dir, n);
      if (statSync(p).isDirectory()) walk(p);
      else if (n === "route.ts" && /[\\/]export[\\/]route\.ts$/.test(p)) out.push(relative(API, p).replace(/\\/g, "/").replace(/\/route\.ts$/, ""));
    }
  };
  walk(API);
  return out.sort();
}

/**
 * Review 7F-M4 L3: every other route that sends a file, with why it is not a bulk export. A new download route fails the
 * suite until it is either an EXPORTS row (bulk data) or listed here (one record, a template, or a fixed sample).
 */
const NON_EXPORT_DOWNLOADS: Record<string, string> = {
  "academic/homework/[id]/attachment": "one homework attachment (owner-bound file read)",
  "academic/marks/template": "marks template for one sheet the caller may edit",
  "academic/report-cards/[id]/pdf": "one report card",
  "admissions/[id]/documents/[docId]": "one admission document",
  "certificates/[id]/pdf": "one issued certificate",
  "documents/preview": "a branded sample PDF (no records)",
  "employees/[id]/documents/[docId]": "one staff document",
  "employees/[id]/photo": "one staff photo",
  "fees/opening-balances/template": "opening-balance template (fee write permission)",
  "fees/receipts/[id]/pdf": "one fee receipt",
  "files/[id]": "one stored file (purpose / owner-bound)",
  "library/catalogue/template": "catalogue template with example rows only",
  "students/import/template": "student import template with one example row only (admission.approve + student.create ALL)",
  "employees/import/template": "staff import template with one example row only (employee.manage + read + personal.read ALL)",
  "inventory/import/template": "opening-stock / asset-register template with one example row only (inventory.manage ALL)",
  "transport/import/template": "transport allocation template with one example row only (transport.manage + transport.assign ALL)",
  "notices/[id]/attachment": "one notice attachment",
  "payroll/slips/[id]/pdf": "one salary slip",
  "portal/homework/[id]/attachment": "one homework attachment for the family's child",
  "portal/notices/[id]/attachment": "one notice attachment for the family",
  "portal/receipts/[id]/pdf": "one receipt for the family's child",
  "portal/report-cards/[id]/pdf": "one report card for the family's child",
  "portal-accounts/slips": "activation slips for one guardian / student / section (portal.account.manage + student.read ALL, audited)",
  "school-documents/[id]": "one school document (confidential → manage)",
  "students/[id]/documents/[docId]": "one student document",
  "students/[id]/photo": "one student photo",
  "transport/crew/[id]/licence": "one licence scan (transport.manage)",
  "transport/vehicles/[id]/documents/[docId]": "one vehicle document",
};
const SENDS_FILE = /content-disposition|privateFileResponse|text\/csv|spreadsheetml|application\/pdf|contentType|pdfResponse|FileResponse/i;

function downloadRoutes(): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const n of readdirSync(dir)) {
      const p = join(dir, n);
      if (statSync(p).isDirectory()) walk(p);
      else if (n === "route.ts" && SENDS_FILE.test(readFileSync(p, "utf8"))) out.push(relative(API, p).replace(/\\/g, "/").replace(/\/route\.ts$/, ""));
    }
  };
  walk(API);
  return out.sort();
}

describe("export gate audit (7F-M4)", () => {
  it("every route that sends a file is an audited export or a listed single-record / template download", () => {
    const known = new Set([...EXPORTS.map((e) => e.route), ...Object.keys(NON_EXPORT_DOWNLOADS)]);
    const onDisk = downloadRoutes(); // walk the API tree once (it was re-walked per listed route: ~29 full reads, slow under load)
    expect(onDisk.filter((r) => !known.has(r))).toEqual([]);
    expect(Object.keys(NON_EXPORT_DOWNLOADS).filter((r) => !onDisk.includes(r))).toEqual([]);
  });

  it("every export route on disk has an audit row (and every row a route)", () => {
    expect(exportRoutes()).toEqual(EXPORTS.map((e) => e.route).sort());
  });

  it.each(EXPORTS)("$route: POST only, same-origin, rate-limited, calls $service", ({ route, service }) => {
    const src = readFileSync(join(API, route, "route.ts"), "utf8");
    expect(src).toMatch(/export async function POST\(/);
    expect(src).not.toMatch(/export async function (GET|PUT|PATCH|DELETE)\(/);
    expect(src).toContain("assertSameOrigin(request.headers");
    expect(src).toContain("enforce(RULES.export");
    expect(src).toContain(`${service}(`);
    // The gate must come before the work: origin and rate limit precede the service call.
    expect(src.indexOf("assertSameOrigin(request.headers")).toBeLessThan(src.indexOf(`${service}(`));
    expect(src.indexOf("enforce(RULES.export")).toBeLessThan(src.indexOf(`${service}(`));
  });

  it.each(EXPORTS)("$route: the expected exporters hold export.run and the domain read at ALL; nobody else does", ({ domain, exporters }) => {
    for (const r of ROLES) {
      const c = roleCtx(r.key);
      const passes = all(c, "export.run") && domain.some((k) => all(c, k));
      expect({ role: r.key, passes }).toEqual({ role: r.key, passes: exporters.includes(r.key) });
    }
  });

  it.each(EXPORTS)("$route: every other seeded role is refused before the database", async ({ call, exporters }) => {
    for (const r of ROLES.filter((x) => !exporters.includes(x.key))) await expect(call(roleCtx(r.key)), r.key).rejects.toBeInstanceOf(ForbiddenError);
  });

  it.each(EXPORTS)("$route: export.run alone, the domain read alone, or the domain read at a narrower scope → refused", async ({ call, domain }) => {
    await expect(call(ctxOf([{ key: "export.run", scope: "ALL" }]))).rejects.toBeInstanceOf(ForbiddenError);
    for (const k of domain) {
      await expect(call(ctxOf([{ key: k, scope: "ALL" }]))).rejects.toBeInstanceOf(ForbiddenError);
      // Review 7F-M4 L1: also scopes the role editor no longer offers (a grant saved before S-08 or written directly).
      for (const s of [...new Set<Scope>([...ALLOWED_SCOPES[k], "ASSIGNED", "SELF"])].filter((x) => x !== "ALL")) await expect(call(ctxOf([{ key: "export.run", scope: "ALL" }, { key: k, scope: s }])), `${k}:${s}`).rejects.toBeInstanceOf(ForbiddenError);
    }
  });

  it.each(EXPORTS)("$route: a portal account is refused, whatever it holds", async ({ call, domain }) => {
    const portal = { portal: { kind: "PARENT", guardianId: "g" } as unknown as AuthContext["portal"] };
    await expect(call(ctxOf([{ key: "export.run", scope: "ALL" }, ...domain.map((k) => ({ key: k, scope: "ALL" as const }))], portal))).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("every export service starts with authorizeExport (export.run at ALL, never portal); nothing checks export.run directly", () => {
    const sources: string[] = [];
    const walk = (dir: string) => {
      for (const n of readdirSync(dir)) {
        const p = join(dir, n);
        if (statSync(p).isDirectory()) walk(p);
        else if (/\.tsx?$/.test(n)) sources.push(readFileSync(p, "utf8"));
      }
    };
    walk(join(process.cwd(), "src", "modules"));
    const code = sources.join("\n");
    expect(code).not.toMatch(/authorize(Any)?\(ctx, \[?"export\.run"/);
    for (const e of EXPORTS) {
      const at = code.indexOf(`export async function ${e.service}(`);
      expect(at, e.service).toBeGreaterThan(-1);
      const body = code.slice(at, at + 400);
      // Review 7F-M4 L2: the FIRST statement of the body (after the signature's closing "{").
      const lines = body.split(/\r?\n/);
      const sig = lines.findIndex((l) => l.trimEnd().endsWith("{"));
      expect(lines[sig + 1]?.trim(), e.service).toBe("authorizeExport(ctx);");
    }
  });

  it("Transport Manager exports only transport reports", () => {
    expect(EXPORTS.filter((e) => e.exporters.includes("TRANSPORT_MANAGER")).map((e) => e.route)).toEqual(["transport/reports/[name]/export"]);
  });
});
