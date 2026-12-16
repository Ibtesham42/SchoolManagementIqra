import type { prisma, Tx } from "@/lib/db";
import { ValidationError } from "@/lib/errors";
import { normalizeName } from "@/modules/students/person-fields";

/**
 * Transaction helpers other modules call (PHASE_3_PLAN.md §6). No authorization here — the calling service has
 * authorized its own operation. Pure where-fragments are structural (no Prisma client import).
 */

/** H4 (owner-approved 2026-11-18): a class teacher's account must be linked to an ACTIVE, TEACHING employee. */
export const ELIGIBLE_CLASS_TEACHER_EMPLOYEE = { employmentStatus: "ACTIVE" as const, staffType: "TEACHING" as const, deletedAt: null };

/**
 * Locks the linked employee row FOR SHARE (a concurrent leaving or unlink — both take FOR UPDATE — waits) and
 * checks H4. Call it BEFORE locking the section: the documented lock order is employee → section/user, the same
 * first lock as an employee's leaving (employee FOR UPDATE → user → sections), so the two can't deadlock.
 */
export async function lockEligibleClassTeacherEmployee(tx: Tx, employeeId: string | null): Promise<void> {
  const refuse = (message: string) => new ValidationError(message, [{ path: "userId", message }]);
  if (!employeeId) throw refuse("This teacher's account isn't linked to a staff record. Link it on the teacher's Staff page first.");
  const [row] = await tx.$queryRaw<{ staff_type: string; employment_status: string }[]>`
    SELECT staff_type::text AS staff_type, employment_status::text AS employment_status
    FROM employee WHERE id = ${employeeId} AND deleted_at IS NULL FOR SHARE`;
  if (!row || row.staff_type !== ELIGIBLE_CLASS_TEACHER_EMPLOYEE.staffType || row.employment_status !== ELIGIBLE_CLASS_TEACHER_EMPLOYEE.employmentStatus) {
    throw refuse("Choose a teacher whose staff record is active and teaching.");
  }
}

/** Phase 4A (AC4): a subject teacher is an ACTIVE, TEACHING employee with an active linked login (for SELF / scope). */
export const ALLOCATABLE_TEACHER_EMPLOYEE = {
  ...ELIGIBLE_CLASS_TEACHER_EMPLOYEE,
  user: { is: { isActive: true, deletedAt: null } },
};

/**
 * Locks the employee FOR SHARE, then its linked login FOR SHARE, and checks AC4. Same first lock as an employee's
 * leaving or unlink (employee FOR UPDATE → user), so the two serialize and can't deadlock. Call BEFORE academic locks.
 */
export async function lockAllocatableTeacher(tx: Tx, employeeId: string): Promise<void> {
  const refuse = (message: string) => new ValidationError(message, [{ path: "employeeId", message }]);
  const [row] = await tx.$queryRaw<{ staff_type: string; employment_status: string }[]>`
    SELECT staff_type::text AS staff_type, employment_status::text AS employment_status
    FROM employee WHERE id = ${employeeId} AND deleted_at IS NULL FOR SHARE`;
  if (!row || row.staff_type !== "TEACHING" || row.employment_status !== "ACTIVE") throw refuse("Choose a teacher whose staff record is active and teaching.");
  const users = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM "user" WHERE employee_id = ${employeeId} AND is_active AND deleted_at IS NULL FOR SHARE`;
  if (users.length !== 1) throw refuse("This teacher has no active login linked to their staff record. Link one on the Staff page first.");
}

/** Phase 7A (O8): a transport crew member who is staff must be an ACTIVE, NON_TEACHING employee. */
export const ELIGIBLE_TRANSPORT_CREW_EMPLOYEE = { employmentStatus: "ACTIVE" as const, staffType: "NON_TEACHING" as const, deletedAt: null };

/**
 * Locks the employee FOR SHARE (a concurrent leaving waits) and checks O8. Returns directory-tier facts only (name,
 * code, work phone — never the personal phone). Call it before the transport locks.
 */
export async function lockEligibleCrewEmployee(tx: Tx, employeeId: string): Promise<{ id: string; fullName: string; employeeCode: string; workPhone: string | null }> {
  const refuse = (message: string) => new ValidationError(message, [{ path: "employeeId", message }]);
  const [row] = await tx.$queryRaw<{ id: string; full_name: string; employee_code: string; work_phone: string | null; staff_type: string; employment_status: string }[]>`
    SELECT id, full_name, employee_code, work_phone, staff_type::text AS staff_type, employment_status::text AS employment_status
    FROM employee WHERE id = ${employeeId} AND deleted_at IS NULL FOR SHARE`;
  if (!row || row.staff_type !== ELIGIBLE_TRANSPORT_CREW_EMPLOYEE.staffType || row.employment_status !== ELIGIBLE_TRANSPORT_CREW_EMPLOYEE.employmentStatus) {
    throw refuse("Choose a staff member whose record is active and non-teaching.");
  }
  return { id: row.id, fullName: row.full_name, employeeCode: row.employee_code, workPhone: row.work_phone };
}

/**
 * Phase 7A (O8): staff a transport manager may pick as crew — ACTIVE, NON_TEACHING; directory tier only (name, code).
 * The transport service authorizes `transport.manage` first (the Transport Manager holds no employee.read ALL).
 */
export async function crewEligibleEmployeesTx(tx: Tx, query: string, take = 20): Promise<{ id: string; fullName: string; employeeCode: string }[]> {
  const q = query.trim().toLowerCase().replace(/\s+/g, " ").slice(0, 60);
  return tx.employee.findMany({
    where: { ...ELIGIBLE_TRANSPORT_CREW_EMPLOYEE, ...(q ? { OR: [{ fullNameNormalized: { contains: q } }, { employeeCode: { contains: q.toUpperCase() } }] } : {}) },
    orderBy: { fullName: "asc" },
    take: Math.min(take, 50),
    select: { id: true, fullName: true, employeeCode: true },
  });
}

/**
 * Phase 7B-M3 (L2): staff as library borrowers — any staff type; directory tier only (name, code, employment status).
 * No authorization here: the library service authorized `library.issue` / `library.manage` at ALL first.
 */
export type LibraryBorrowerEmployee = { id: string; fullName: string; employeeCode: string; employmentStatus: "ACTIVE" | "ON_LEAVE" | "RESIGNED" | "TERMINATED" | "RETIRED" };

export async function searchLibraryBorrowerEmployeesTx(db: Tx | typeof prisma, query: string, take = 20): Promise<LibraryBorrowerEmployee[]> {
  const q = query.normalize("NFKC").trim().slice(0, 60);
  if (q.length < 2) return [];
  const lower = normalizeName(q).replace(/[\\%_]/g, (c) => `\\${c}`);
  return db.employee.findMany({
    where: { deletedAt: null, OR: [{ employeeCode: { equals: q.toUpperCase() } }, { fullNameNormalized: { contains: lower } }] },
    orderBy: [{ fullName: "asc" }, { id: "asc" }],
    take: Math.min(take, 50),
    select: { id: true, fullName: true, employeeCode: true, employmentStatus: true },
  });
}

/** Directory facts of one staff borrower (any status), or null when missing / removed. */
export async function libraryBorrowerEmployeeTx(db: Tx | typeof prisma, employeeId: string): Promise<LibraryBorrowerEmployee | null> {
  return db.employee.findFirst({ where: { id: employeeId, deletedAt: null }, select: { id: true, fullName: true, employeeCode: true, employmentStatus: true } });
}

/** FOR SHARE on the staff row (a concurrent leaving waits for the loan to commit). Null when missing / removed. */
export async function lockLibraryBorrowerEmployeeTx(tx: Tx, employeeId: string): Promise<LibraryBorrowerEmployee | null> {
  await tx.$queryRaw`SELECT set_config('lock_timeout', '5s', true) AS lock_timeout`;
  const rows = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM employee WHERE id = ${employeeId} AND deleted_at IS NULL FOR SHARE`;
  return rows.length ? libraryBorrowerEmployeeTx(tx, employeeId) : null;
}

/** Labels for staff borrowers in lists (any status, removed ones absent). */
export async function libraryEmployeeLabelsTx(db: Tx | typeof prisma, ids: readonly string[]): Promise<Map<string, { employeeCode: string; fullName: string }>> {
  const out = new Map<string, { employeeCode: string; fullName: string }>();
  for (let i = 0; i < ids.length; i += 1000) {
    const rows = await db.employee.findMany({ where: { id: { in: ids.slice(i, i + 1000) }, deletedAt: null }, select: { id: true, employeeCode: true, fullName: true } });
    for (const r of rows) out.set(r.id, { employeeCode: r.employeeCode, fullName: r.fullName });
  }
  return out;
}

/**
 * Phase 7D: the same minimal staff lookups (id, code, name, employment status — no contact or personal data) for
 * inventory issue-to and asset custodians. No authorization: the caller authorized inventory.manage.
 */
export const searchStaffForRecordsTx = searchLibraryBorrowerEmployeesTx;
export const staffForRecordsTx = libraryBorrowerEmployeeTx;
export const lockStaffForRecordsTx = lockLibraryBorrowerEmployeeTx;
export const staffLabelsTx = libraryEmployeeLabelsTx;

/** Phase 7D picker: ACTIVE staff (id, code, name only), name order, capped. No authorization (caller holds inventory.manage). */
export async function activeStaffOptionsTx(db: Tx | typeof prisma, take = 500): Promise<{ id: string; label: string }[]> {
  const rows = await db.employee.findMany({ where: { deletedAt: null, employmentStatus: "ACTIVE" }, orderBy: [{ fullName: "asc" }, { id: "asc" }], take: Math.min(take, 1000), select: { id: true, fullName: true, employeeCode: true } });
  return rows.map((r) => ({ id: r.id, label: `${r.fullName} (${r.employeeCode})` }));
}

/**
 * Phase 7F-M3 (asset register import): current staff (ACTIVE, not removed) by employee code, for custodians. With
 * `lock`, the rows are taken FOR SHARE in id order (inside the importer's transaction) so they can't leave mid-import.
 */
export async function currentStaffByCodesTx(db: Tx | typeof prisma, codes: readonly string[], lock = false): Promise<Map<string, string>> {
  if (codes.length === 0) return new Map();
  // Case-insensitive: callers pass upper-cased codes, but nothing in the database forces a stored code to upper case.
  const rows = await db.employee.findMany({ where: { employeeCode: { in: [...codes], mode: "insensitive" }, employmentStatus: "ACTIVE", deletedAt: null }, select: { id: true, employeeCode: true }, take: codes.length * 2 });
  if (lock && rows.length) {
    // Review 7F-M3 M1: lock, then keep only rows still current IN THE SAME statement (a termination that committed
    // while this waited is seen after the lock), as createAsset's lockStaffForRecordsTx re-check does.
    const ids = rows.map((r) => r.id).sort();
    const still = new Set(
      (await (db as Tx).$queryRaw<{ id: string }[]>`SELECT id FROM employee WHERE id = ANY(${ids}) AND deleted_at IS NULL AND employment_status = 'ACTIVE' ORDER BY id FOR SHARE`).map((r) => r.id),
    );
    return new Map(rows.filter((r) => still.has(r.id)).map((r) => [r.employeeCode.toUpperCase(), r.id]));
  }
  return new Map(rows.map((r) => [r.employeeCode.toUpperCase(), r.id]));
}
