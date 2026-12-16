import { prisma, type Tx } from "@/lib/db";
import { auditMany, type AuditActor, type AuditEntry } from "@/lib/audit";
import { toCsv } from "@/lib/csv";
import { isTransactionBusy, isUniqueViolation } from "@/lib/db-errors";
import { ConflictError, ForbiddenError, ServiceBusyError, ValidationError } from "@/lib/errors";
import { todayInTimeZone } from "@/lib/format";
import { newRowId } from "@/lib/ids";
import { tableDigest } from "@/lib/import/flow";
import { readTable, toXlsx } from "@/lib/import/tabular";
import { hasPermission, scopeFor, type AuthContext } from "@/lib/rbac/authorize";
import { ensureSequenceAtLeast, LEGACY_SEQ_MAX, legacyKeys, legacySequenceOf, nextSequenceBlock } from "@/lib/sequence";
import { readEmployeeSettings } from "@/modules/settings/settings.service";
import { canReadPersonal } from "./hr.policy";
import { DEFAULT_EMPLOYEE_CODE_FORMAT, EMPLOYEE_CODE_SEQUENCE, planEmployeeCode, redactForAudit, renderEmployeeCode } from "./hr.rules";
import { EMPLOYEE_IMPORT_EXAMPLE, EMPLOYEE_IMPORT_HEADER, employeeImportLookups, planEmployeeImport, type EmployeeImportPlan } from "./employee-import.rules";

/**
 * Phase 7F-M2 — go-live staff import (O31, O32, ADR-056). Same gate as registering one employee (`registerEmployee`):
 * `employee.manage` + `employee.read` at ALL + `employee.personal.read` (date of birth and personal phone are personal
 * tier), never a portal account. In memory (≤ 500 rows); preview writes nothing; confirm re-reads the same file (digest
 * compared) and re-plans inside one transaction: import advisory lock → departments / designations FOR SHARE (id order)
 * → sequences LAST. Each employee gets the JOINED service event, as on the form. No PAN / bank / Aadhaar / salary
 * columns exist. Audit: one `employee.create` per row with personal and employment terms redacted (as registration).
 */
const IMPORT_LOCK = "school_erp.hr.employee_import";
const LOCK_TIMEOUT = "5s";
const actorOf = (ctx: AuthContext): AuditActor => ({ userId: ctx.userId, label: ctx.username, ipHash: ctx.ipHash, requestId: ctx.requestId });
const iso = (d: Date) => d.toISOString().slice(0, 10);
const day = (v: string) => new Date(`${v}T00:00:00.000Z`);

export function canImportEmployees(ctx: AuthContext): boolean {
  return (
    !ctx.portal &&
    hasPermission(ctx, "employee.manage") &&
    scopeFor(ctx, "employee.manage") === "ALL" &&
    hasPermission(ctx, "employee.read") &&
    scopeFor(ctx, "employee.read") === "ALL" &&
    canReadPersonal(ctx)
  );
}
function assertCanImport(ctx: AuthContext): void {
  if (!canImportEmployees(ctx)) throw new ForbiddenError("You don't have permission to import staff.");
}

export async function employeeImportTemplate(ctx: AuthContext, format: "csv" | "xlsx") {
  assertCanImport(ctx);
  const example = [[...EMPLOYEE_IMPORT_EXAMPLE]];
  const body = format === "csv" ? new TextEncoder().encode(toCsv([...EMPLOYEE_IMPORT_HEADER], example)) : await toXlsx("Staff", EMPLOYEE_IMPORT_HEADER, example);
  return { body, fileName: `staff-import-template.${format}`, contentType: format === "csv" ? "text/csv; charset=utf-8" : "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" };
}

async function planAgainstDb(db: Tx | typeof prisma, rows: string[][], today: string): Promise<EmployeeImportPlan> {
  const look = employeeImportLookups(rows);
  const [departments, designations, existing] = await Promise.all([
    db.department.findMany({ take: 500, select: { id: true, code: true, nameKey: true, isActive: true } }),
    db.designation.findMany({ take: 500, select: { id: true, code: true, nameKey: true, isActive: true, staffType: true } }),
    look.codes.length || look.names.length
      ? db.employee.findMany({
          // Codes: removed records too (the unique index covers them). Names: live records only.
          where: { OR: [{ employeeCode: { in: look.codes } }, { deletedAt: null, fullNameNormalized: { in: look.names } }] },
          take: 3000,
          select: { employeeCode: true, fullNameNormalized: true, dob: true, deletedAt: true },
        })
      : Promise.resolve([]),
  ]);
  const plan = planEmployeeImport(rows, {
    departments: departments.map((d) => ({ id: d.id, code: d.code, nameKey: d.nameKey, isActive: d.isActive })),
    designations: designations.map((d) => ({ id: d.id, code: d.code, nameKey: d.nameKey, isActive: d.isActive, staffType: d.staffType })),
    existing: existing.map((e) => ({ employeeCode: e.employeeCode, fullNameNormalized: e.fullNameNormalized, dob: iso(e.dob), deleted: e.deletedAt !== null })),
    today,
  });
  // Review 7F-M2 M1: a legacy code of the current format with a huge {SEQ} would push its counter out of range.
  const settings = await readEmployeeSettings(db as Tx);
  const format = settings.employeeCodeFormat ?? DEFAULT_EMPLOYEE_CODE_FORMAT;
  const tooBig = new Set(plan.employees.filter((e) => e.employeeCode && (legacySequenceOf(e.employeeCode, format, settings.shortCode)?.seq ?? 0) > LEGACY_SEQ_MAX).map((e) => e.row));
  if (tooBig.size === 0) return plan;
  const employees = plan.employees.filter((e) => !tooBig.has(e.row));
  return {
    ...plan,
    problems: [...plan.problems, ...[...tooBig].map((row) => ({ row, message: `This employee code looks like one the ERP generates, with a serial above ${LEGACY_SEQ_MAX.toLocaleString("en-IN")}. Check it for a typo.` }))].sort((a, b) => a.row - b.row),
    employees,
    counts: { ...plan.counts, employees: employees.length, legacyCodes: employees.filter((e) => e.employeeCode).length },
  };
}

/** Preview: counts, problems and per row only the code and name (the person importing can read personal details anyway). */
function summary(plan: EmployeeImportPlan) {
  return { fileProblem: plan.fileProblem, problems: plan.problems, counts: plan.counts, rows: plan.employees.map((e) => ({ row: e.row, employeeCode: e.employeeCode, fullName: e.fullName })) };
}

export async function previewEmployeeImport(ctx: AuthContext, input: { bytes: Uint8Array; fileName: string }) {
  assertCanImport(ctx);
  const { format, rows } = await readTable(input.bytes, input.fileName);
  const settings = await readEmployeeSettings(prisma);
  const plan = await planAgainstDb(prisma, rows, todayInTimeZone(settings.timezone ?? undefined));
  return { format, plan: summary(plan), digest: tableDigest(rows), canConfirm: plan.fileProblem === null && plan.problems.length === 0 && plan.employees.length > 0 };
}

export async function confirmEmployeeImport(ctx: AuthContext, input: { digest: string; bytes: Uint8Array; fileName: string }) {
  assertCanImport(ctx);
  const { rows } = await readTable(input.bytes, input.fileName);
  if (tableDigest(rows) !== input.digest) throw new ConflictError("This is not the file you checked. Check it again before importing.");
  const actor = actorOf(ctx);
  try {
    return await prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT set_config('lock_timeout', ${LOCK_TIMEOUT}, true) AS lock_timeout`;
        await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtext(${IMPORT_LOCK}))`;
        const settings = await readEmployeeSettings(tx);
        const plan = await planAgainstDb(tx, rows, todayInTimeZone(settings.timezone ?? undefined));
        if (plan.fileProblem) throw new ValidationError(plan.fileProblem);
        if (plan.problems.length) throw new ConflictError(`The file has ${plan.problems.length} problem row(s) now. Check the file again.`);
        if (plan.employees.length === 0) throw new ConflictError("Every person in this file is already a staff member. Nothing to import.");
        // Master data must stay active until commit (as registerEmployee): FOR SHARE in id order, then re-check.
        const deptIds = [...new Set(plan.employees.map((e) => e.departmentId))].sort();
        const desigIds = [...new Set(plan.employees.map((e) => e.designationId))].sort();
        const d = await tx.$queryRaw<{ id: string; is_active: boolean }[]>`SELECT id, is_active FROM department WHERE id = ANY(${deptIds}) ORDER BY id FOR SHARE`;
        const g = await tx.$queryRaw<{ id: string; is_active: boolean; staff_type: string }[]>`SELECT id, is_active, staff_type::text AS staff_type FROM designation WHERE id = ANY(${desigIds}) ORDER BY id FOR SHARE`;
        // Review L1: the staff type comes from the designation — it must still be what was planned, now that it is locked.
        const typeOf = new Map(g.map((x) => [x.id, x.staff_type]));
        const typeChanged = plan.employees.some((e) => typeOf.get(e.designationId) !== e.staffType);
        if (typeChanged || d.length !== deptIds.length || g.length !== desigIds.length || [...d, ...g].some((x) => !x.is_active)) throw new ConflictError("A department or designation changed while importing. Check the file again.");

        // ─── Sequences LAST ───
        const format = settings.employeeCodeFormat ?? DEFAULT_EMPLOYEE_CODE_FORMAT;
        // O32: legacy codes verbatim; raise every counter the current format could have produced one from.
        const floors = new Map<string, number>();
        for (const e of plan.employees) {
          if (!e.employeeCode) continue;
          const legacy = legacySequenceOf(e.employeeCode, format, settings.shortCode);
          if (!legacy) continue;
          if (legacy.seq > LEGACY_SEQ_MAX) throw new ConflictError("A legacy number in the file is too large. Check the file again.");
          for (const key of legacyKeys(EMPLOYEE_CODE_SEQUENCE, format, legacy)) floors.set(key, Math.max(floors.get(key) ?? 0, legacy.seq));
        }
        for (const [key, floor] of [...floors].sort(([a], [b]) => a.localeCompare(b))) await ensureSequenceAtLeast(tx, key, floor);
        // Blank codes: generated per joining-year key, in blocks.
        const plans = plan.employees.map((e) => (e.employeeCode ? null : planEmployeeCode({ configuredFormat: settings.employeeCodeFormat, joiningDate: day(e.joiningDate), schoolCode: settings.shortCode })));
        const need = new Map<string, number>();
        for (const p of plans) if (p) need.set(p.key, (need.get(p.key) ?? 0) + 1);
        const next = new Map<string, number>();
        for (const [key, n] of [...need].sort(([a], [b]) => a.localeCompare(b))) next.set(key, await nextSequenceBlock(tx, key, n));
        const codes = plan.employees.map((e, i) => {
          const p = plans[i];
          if (!p) return e.employeeCode!;
          const seq = next.get(p.key)!;
          next.set(p.key, seq + 1);
          return renderEmployeeCode(p, seq);
        });

        // ─── Inserts (app-side ids link employee and service event) ───
        const ids = plan.employees.map(() => newRowId());
        await tx.employee.createMany({
          data: plan.employees.map((e, i) => ({
            id: ids[i]!,
            employeeCode: codes[i]!,
            staffType: e.staffType,
            appointmentType: e.appointmentType,
            firstName: e.firstName,
            middleName: e.middleName,
            lastName: e.lastName,
            fullName: e.fullName,
            fullNameNormalized: e.fullNameNormalized,
            dob: day(e.dob),
            gender: e.gender,
            personalPhone: e.personalPhone,
            workPhone: e.workPhone,
            personalEmail: e.personalEmail,
            workEmail: e.workEmail,
            departmentId: e.departmentId,
            designationId: e.designationId,
            joiningDate: day(e.joiningDate),
            confirmationDate: e.confirmationDate ? day(e.confirmationDate) : null,
            createdById: ctx.userId,
          })),
        });
        await tx.employeeServiceEvent.createMany({
          data: plan.employees.map((e, i) => ({
            employeeId: ids[i]!,
            eventType: "JOINED" as const,
            effectiveDate: day(e.joiningDate),
            after: { staffType: e.staffType, appointmentType: e.appointmentType, departmentId: e.departmentId, designationId: e.designationId, reportsToId: null },
            actedById: ctx.userId,
          })),
        });
        const entries: AuditEntry[] = plan.employees.map((e, i) => ({
          action: "employee.create",
          entityType: "Employee",
          entityId: ids[i]!,
          after: {
            ...redactForAudit({ employeeCode: codes[i], staffType: e.staffType, appointmentType: e.appointmentType, departmentId: e.departmentId, designationId: e.designationId, reportsToId: null, joiningDate: e.joiningDate, confirmationDate: e.confirmationDate, employmentStatus: "ACTIVE" }),
            source: "import",
          },
        }));
        entries.push({ action: "employee.import", entityType: "Employee", entityId: "import", after: { rows: plan.counts.rows, employees: ids.length, skipped: plan.counts.skipped, legacyCodes: plan.counts.legacyCodes, generatedCodes: plan.counts.generatedCodes } });
        await auditMany(tx, actor, entries);
        const generated = codes.filter((_, i) => plans[i]);
        return { ...plan.counts, generatedFrom: generated[0] ?? null, generatedTo: generated.at(-1) ?? null };
      },
      { timeout: 60_000, maxWait: 10_000 },
    );
  } catch (e) {
    if (isTransactionBusy(e)) throw new ServiceBusyError();
    if (isUniqueViolation(e, "employeeCode")) throw new ConflictError("An employee code in the file was just used, or the generated codes collide with it. Check the file again, or ask a Super Admin to check the employee ID format.");
    throw e;
  }
}
