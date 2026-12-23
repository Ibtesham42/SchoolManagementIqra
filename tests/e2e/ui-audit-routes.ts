import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";

/**
 * Which pages ui-audit.spec opens and with which record. Kept apart from the spec so a unit test can prove, against a
 * real schema with the run's fixtures (tests/unit/e2e-ui-audit-routes.test.ts), that EVERY page has a record to open.
 */

/** Every page.tsx under src/app/<area>, as a route pattern ("(group)" segments dropped). */
export function discover(app: string, area: "erp" | "portal"): string[] {
  const out: string[] = [];
  const walk = (dir: string, segs: string[]) => {
    for (const name of readdirSync(dir)) {
      const full = join(dir, name);
      if (statSync(full).isDirectory()) walk(full, /^\(.*\)$/.test(name) ? segs : [...segs, name]);
      else if (name === "page.tsx") out.push("/" + segs.join("/"));
    }
  };
  walk(join(app, area), [area]);
  return out.sort();
}

/** `id` / `id2` fill the route's [segments] in order; `query` is appended. */
export interface AuditRecord { id: string | null; id2?: string | null; query?: string | null }

/** This run's kind of fixture row (e2e + 20 hex), never anyone else's record. */
const FIX = `id ~ '^e2e[0-9a-f]{20}$'`;
const fixture = (table: string, where = "TRUE") => `SELECT id FROM ${table} WHERE ${FIX} AND ${where} ORDER BY id LIMIT 1`;

/** Read-only lookups of an existing record for each dynamic page (Test holds synthetic data only). */
export const ERP_IDS: Record<string, string> = {
  "/erp/academic/exams/[id]": `SELECT id FROM examination ORDER BY id LIMIT 1`,
  "/erp/academic/exams/[id]/results": `SELECT id FROM examination ORDER BY id LIMIT 1`,
  "/erp/admissions/[id]": `SELECT id FROM admission_application ORDER BY id LIMIT 1`,
  "/erp/admissions/[id]/edit": `SELECT id FROM admission_application WHERE status = 'DRAFT' ORDER BY id LIMIT 1`,
  "/erp/assistant/knowledge/[id]": fixture("assistant_knowledge"),
  "/erp/certificates/[id]": fixture("certificate"),
  "/erp/enquiries/[id]": fixture("admission_enquiry"),
  "/erp/events/[id]": fixture("school_event"),
  "/erp/fees/collect/[studentId]": `SELECT student_id AS id FROM fee_invoice ORDER BY id LIMIT 1`,
  "/erp/fees/receipts/[id]": `SELECT id FROM fee_payment ORDER BY id LIMIT 1`,
  "/erp/fees/students/[id]": `SELECT student_id AS id FROM fee_invoice ORDER BY id LIMIT 1`,
  "/erp/hr/employees/[id]": `SELECT id FROM employee WHERE deleted_at IS NULL ORDER BY id LIMIT 1`,
  "/erp/hr/employees/[id]/edit": `SELECT id FROM employee WHERE deleted_at IS NULL ORDER BY id LIMIT 1`,
  "/erp/hr/employees/[id]/status": `SELECT id FROM employee WHERE deleted_at IS NULL ORDER BY id LIMIT 1`,
  "/erp/inventory/assets/[id]": fixture("asset"),
  "/erp/inventory/items/[id]": fixture("inventory_item"),
  "/erp/library/books/[id]": fixture("library_book"),
  // A notice staff can read: live and addressed to staff.
  "/erp/notices/[id]": `SELECT id FROM notice WHERE status = 'PUBLISHED' AND audience IN ('STAFF','ALL') AND publish_at <= now() AND expires_at > now() ORDER BY id LIMIT 1`,
  "/erp/notices/manage/[id]": `SELECT id FROM notice ORDER BY id LIMIT 1`,
  "/erp/notices/manage/[id]/edit": `SELECT id FROM notice WHERE status = 'DRAFT' ORDER BY id LIMIT 1`, // a published one redirects
  "/erp/payroll/runs/[id]": `SELECT id FROM payroll_run ORDER BY id LIMIT 1`,
  "/erp/payroll/salaries/[employeeId]": `SELECT employee_id AS id FROM employee_salary ORDER BY id LIMIT 1`,
  "/erp/payroll/slips/[id]": `SELECT id FROM payroll_slip ORDER BY id LIMIT 1`,
  "/erp/roles/[id]": `SELECT id FROM role WHERE key = 'SCHOOL_ADMIN'`,
  "/erp/school-documents/[id]": fixture("school_document"),
  "/erp/staff-attendance/staff/[id]": `SELECT id FROM employee WHERE deleted_at IS NULL ORDER BY id LIMIT 1`,
  "/erp/students/[id]": `SELECT id FROM student WHERE deleted_at IS NULL ORDER BY id LIMIT 1`,
  "/erp/students/[id]/edit": `SELECT id FROM student WHERE deleted_at IS NULL ORDER BY id LIMIT 1`,
  "/erp/students/[id]/guardians": `SELECT id FROM student WHERE deleted_at IS NULL ORDER BY id LIMIT 1`,
  "/erp/students/[id]/status": `SELECT id FROM student WHERE deleted_at IS NULL ORDER BY id LIMIT 1`,
  "/erp/students/registration/[sectionId]": `SELECT id FROM section ORDER BY id LIMIT 1`,
  // Not a dynamic segment, but the page needs ?es=<exam subject>&section=<section of that class>.
  "/erp/academic/marks/sheet": `SELECT es.id, 'es=' || es.id || '&section=' || s.id AS query FROM exam_subject es JOIN class_subject cs ON cs.id = es.class_subject_id
     JOIN section s ON s.class_id = cs.class_id AND s.academic_session_id = es.academic_session_id ORDER BY es.id, s.id LIMIT 1`,
  // Phase 7A-M6: the e2e transport fixture (portal-fixture enrollFixtureChild) — fixture rows only (M6 review L-3).
  "/erp/transport/vehicles/[id]": `SELECT id FROM transport_vehicle WHERE id ~ '^e2e[0-9a-f]{20}$' AND label LIKE 'E2E Audit Bus %' AND deleted_at IS NULL ORDER BY id LIMIT 1`,
  "/erp/transport/vehicles/[id]/edit": `SELECT id FROM transport_vehicle WHERE id ~ '^e2e[0-9a-f]{20}$' AND label LIKE 'E2E Audit Bus %' AND deleted_at IS NULL ORDER BY id LIMIT 1`,
  "/erp/transport/crew/[id]": `SELECT id FROM transport_crew WHERE id ~ '^e2e[0-9a-f]{20}$' AND external_name LIKE 'E2E Audit Attendant %' ORDER BY id LIMIT 1`,
  "/erp/transport/routes/[id]": `SELECT id FROM transport_route WHERE id ~ '^e2e[0-9a-f]{20}$' AND name LIKE 'E2E Audit Route %' ORDER BY id LIMIT 1`,
  "/erp/transport/routes/[id]/manifest": `SELECT id FROM transport_route WHERE id ~ '^e2e[0-9a-f]{20}$' AND name LIKE 'E2E Audit Route %' ORDER BY id LIMIT 1`,
  "/erp/users/[id]": `SELECT id FROM "user" WHERE deleted_at IS NULL AND username NOT LIKE 'e2e-%' ORDER BY id LIMIT 1`,
  "/erp/website/downloads/[id]": fixture("cms_download"),
  "/erp/website/gallery/[id]": fixture("cms_gallery_album"),
  "/erp/website/pages/[id]": fixture("cms_page"),
  "/erp/website/pages/[id]/add": `SELECT id, 'type=hero' AS query FROM cms_page WHERE ${FIX} ORDER BY id LIMIT 1`,
  "/erp/website/pages/[id]/sections/[sectionId]": `SELECT page_id AS id, id AS id2 FROM cms_section WHERE ${FIX} ORDER BY id LIMIT 1`,
  "/erp/website/posts/[id]": fixture("cms_post"),
};

export const PORTAL_IDS: Record<string, string> = {
  // A notice a parent can open: live (published, started, not expired) and school-wide for a parent audience.
  "/portal/notices/[id]": `SELECT n.id FROM notice n JOIN academic_session a ON a.id = n.academic_session_id
     WHERE n.status = 'PUBLISHED' AND n.scope = 'SCHOOL' AND n.audience IN ('FAMILIES','PARENTS','ALL') AND n.publish_at <= now()
       AND (n.expires_at > now() OR (n.expires_at IS NULL AND a.end_date >= current_date)) ORDER BY n.id LIMIT 1`,
};

/** The address to open, or null when a [segment] has no record (the audit reports it as a finding). */
export function auditUrl(route: string, needsRecord: boolean, rec: AuditRecord | null | undefined): string | null {
  if (!needsRecord) return route;
  const ids = [rec?.id, rec?.id2];
  let missing = !rec?.id;
  const path = route.replace(/\[[^\]]+\]/g, () => {
    const id = ids.shift();
    if (!id) missing = true;
    return encodeURIComponent(id ?? "");
  });
  return missing ? null : rec?.query ? `${path}?${rec.query}` : path;
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/**
 * The audit in parts, each a Playwright --grep, so no launcher run comes near its 60-minute limit. Whole areas
 * (/erp/<area>) stay together; every page is in exactly one part (unit test). The portal is the last part.
 */
export function auditParts(erp: readonly string[], maxPages = 45): string[] {
  const areas = new Map<string, number>();
  for (const r of erp) areas.set(r.split("/")[2] ?? "", (areas.get(r.split("/")[2] ?? "") ?? 0) + 1);
  const parts: { names: string[]; n: number }[] = [];
  for (const [name, n] of [...areas].sort(([a], [b]) => a.localeCompare(b))) {
    const last = parts.at(-1);
    if (last && last.n + n <= maxPages) {
      last.names.push(name);
      last.n += n;
    } else parts.push({ names: [name], n });
  }
  // "/erp" itself has no area: it must match only when nothing follows.
  const grep = (names: string[]) => `ERP /erp(${names.map((x) => (x ? `/${escape(x)}(/|\\s|$)` : "(\\s|$)")).join("|")})`;
  return [...parts.map((p) => grep(p.names)), "Portal /portal"];
}
