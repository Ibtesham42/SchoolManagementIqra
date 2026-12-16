import { prisma, type Tx } from "@/lib/db";
import { auditMany, type AuditActor, type AuditEntry } from "@/lib/audit";
import { toCsv } from "@/lib/csv";
import { ConflictError, ForbiddenError, NotFoundError, ServiceBusyError, ValidationError } from "@/lib/errors";
import { newRowId } from "@/lib/ids";
import { tableDigest } from "@/lib/import/flow";
import { readTable, toXlsx } from "@/lib/import/tabular";
import { hasPermission, scopeFor, type AuthContext } from "@/lib/rbac/authorize";
import { ensureSequenceAtLeast, LEGACY_SEQ_MAX, legacyKeys, legacySequenceOf, nextSequenceBlock } from "@/lib/sequence";
import { isTransactionBusy, isUniqueViolationOf } from "@/lib/db-errors";
import { todayInTimeZone } from "@/lib/format";
import { assertSessionWritable } from "@/modules/academic/academic.rules";
import { lockSessionShared, sessionFacts } from "@/modules/academic/academic.tx";
import { getSchoolTimezone } from "@/modules/settings/settings.public";
import { readAdmissionSettings } from "@/modules/settings/settings.service";
import { appendRollNumberOnEnrollment } from "./roll-numbers.service";
import { normalizeName } from "./person-fields";
import { ADMISSION_NO_SEQUENCE, DEFAULT_ADMISSION_NO_FORMAT, planPermanentIds, renderId } from "./students.rules";
import { z } from "zod";
import { audit } from "@/lib/audit";
import {
  IMPORT_WINDOW_MINUTES,
  IMPORT_WINDOW_REASON,
  importWindowProblem,
  planStudentImport,
  STUDENT_IMPORT_EXAMPLE,
  STUDENT_IMPORT_HEADER,
  studentImportLookups,
  type ImportWindowFacts,
  type StudentImportPlan,
} from "./student-import.rules";

/**
 * Phase 7F-M1 — go-live import of students who were admitted before the ERP (O31, O32, ADR-056, ADR-059).
 *
 * Who: `admission.approve` AND `student.create`, both at ALL, never a portal account (PHASE_7_PLAN §3 "Imports"). The
 * import registers students without an application, so it needs the approver's authority (the four-eyes rule S-14
 * protects one-by-one admissions; a go-live load is a bulk, audited act by an approver).
 * How: in memory (≤ 500 rows, lib/import/tabular), preview writes nothing; confirm re-reads the SAME file (digest
 * compared), re-plans inside one transaction under the approval's locks and writes all rows or none.
 * Locks (same order as admissions.approveApplication, so the two serialize and never deadlock): import advisory lock →
 * session FOR SHARE → the session's classes FOR SHARE ORDER BY id → sections FOR UPDATE ORDER BY id (capacity exact
 * against parallel approvals) → sequences LAST. Guardians are always created new (review M1; linking is manual, D9). Audit entries carry ids and numbers only — never names, dates of birth or phones.
 */
const IMPORT_LOCK = "school_erp.students.import";
const LOCK_TIMEOUT = "5s";
const actorOf = (ctx: AuthContext): AuditActor => ({ userId: ctx.userId, label: ctx.username, ipHash: ctx.ipHash, requestId: ctx.requestId });
const at = (ctx: AuthContext, k: "admission.approve" | "student.create") => hasPermission(ctx, k) && scopeFor(ctx, k) === "ALL";

export function canImportStudents(ctx: AuthContext): boolean {
  return !ctx.portal && at(ctx, "admission.approve") && at(ctx, "student.create");
}
function assertCanImport(ctx: AuthContext): void {
  if (!canImportStudents(ctx)) throw new ForbiddenError("You don't have permission to import students.");
}

export async function studentImportTemplate(ctx: AuthContext, format: "csv" | "xlsx") {
  assertCanImport(ctx);
  const example = [[...STUDENT_IMPORT_EXAMPLE]];
  const body = format === "csv" ? new TextEncoder().encode(toCsv([...STUDENT_IMPORT_HEADER], example)) : await toXlsx("Students", STUDENT_IMPORT_HEADER, example);
  return { body, fileName: `student-import-template.${format}`, contentType: format === "csv" ? "text/csv; charset=utf-8" : "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" };
}

// ─── The time-limited Super Admin window (owner decision 2026-12-15) ───────────────────────────────────────────────

const WINDOW_LOCK = "school_erp.students.import_window";

/** Only a Super Admin (never a portal account) opens or closes the window. */
export function canManageImportWindow(ctx: AuthContext): boolean {
  return ctx.isSuperAdmin && !ctx.portal;
}
function assertCanManageWindow(ctx: AuthContext): void {
  if (!canManageImportWindow(ctx)) throw new ForbiddenError("Only a Super Admin can open or close the student import window.");
}

export const openImportWindowSchema = z
  .object({
    reason: z
      .string()
      .transform((v) => v.normalize("NFC").trim().replace(/\s+/g, " "))
      // Counted in code points, as the database CHECK (char_length) counts them.
      .pipe(
        z
          .string()
          .refine((v) => [...v].length >= IMPORT_WINDOW_REASON.min, `Give a reason of at least ${IMPORT_WINDOW_REASON.min} characters.`)
          .refine((v) => [...v].length <= IMPORT_WINDOW_REASON.max, `Use at most ${IMPORT_WINDOW_REASON.max} characters.`),
      ),
  })
  .strict();
export const closeImportWindowSchema = z.object({ id: z.string().trim().min(1).max(64) }).strict();

interface WindowRow {
  id: string;
  opened_by_id: string;
  reason: string;
  opened_at: Date;
  expires_at: Date;
  closed_at: Date | null;
  /**
   * The database's WALL clock (`clock_timestamp()`, not `now()`, which is frozen at the start of a transaction — review:
   * a re-check at commit time must see the real time). Expiry is always judged by the database, never the app server.
   */
  db_now: Date;
}
const facts = (w: WindowRow | undefined): ImportWindowFacts | null => (w ? { id: w.id, openedById: w.opened_by_id, expiresAt: w.expires_at, closedAt: w.closed_at } : null);

/**
 * Review: a window lives only while its opener still holds the authority — an active, non-removed account that is a
 * Super Admin now and not under a forced password change. Otherwise the window counts as closed.
 */
async function openerStillAuthorized(db: Tx | typeof prisma, openerId: string): Promise<boolean> {
  const rows = await db.$queryRaw<{ ok: boolean }[]>`
    SELECT (u.is_active AND u.deleted_at IS NULL AND NOT u.must_change_password
            AND EXISTS (SELECT 1 FROM user_role ur JOIN role r ON r.id = ur.role_id WHERE ur.user_id = u.id AND r.key = 'SUPER_ADMIN' AND r.is_system)) AS ok
      FROM "user" u WHERE u.id = ${openerId}`;
  return rows[0]?.ok === true;
}

/** The window open right now (database clock), or null. */
async function openWindow(db: Tx | typeof prisma, lock: "none" | "share"): Promise<WindowRow | undefined> {
  const rows =
    lock === "share"
      ? await db.$queryRaw<WindowRow[]>`SELECT id, opened_by_id, reason, opened_at, expires_at, closed_at, clock_timestamp() AS db_now FROM student_import_window WHERE closed_at IS NULL AND expires_at > clock_timestamp() ORDER BY opened_at DESC LIMIT 1 FOR SHARE`
      : await db.$queryRaw<WindowRow[]>`SELECT id, opened_by_id, reason, opened_at, expires_at, closed_at, clock_timestamp() AS db_now FROM student_import_window WHERE closed_at IS NULL AND expires_at > clock_timestamp() ORDER BY opened_at DESC LIMIT 1`;
  return rows[0];
}

/** For the import page: the open window (who opened it, why, until when), visible to importers and Super Admins. */
export async function currentImportWindow(ctx: AuthContext) {
  if (!canImportStudents(ctx) && !canManageImportWindow(ctx)) throw new ForbiddenError("You don't have permission to import students.");
  const w = await openWindow(prisma, "none");
  if (!w || !(await openerStillAuthorized(prisma, w.opened_by_id))) return null;
  const by = await prisma.user.findUnique({ where: { id: w.opened_by_id }, select: { displayName: true } });
  return { id: w.id, reason: w.reason, openedAt: w.opened_at, expiresAt: w.expires_at, openedByName: by?.displayName ?? "a Super Admin", openedByYou: w.opened_by_id === ctx.userId };
}

/**
 * A Super Admin opens the exception for 30 minutes with a reason. Any window still open is closed first (one at a time,
 * serialized by an advisory lock); times come from the database clock. Audited `student.import_window.open`.
 */
export async function openImportWindow(ctx: AuthContext, input: z.input<typeof openImportWindowSchema>) {
  assertCanManageWindow(ctx);
  const { reason } = openImportWindowSchema.parse(input);
  const id = newRowId();
  try {
    return await openWindowTx(ctx, id, reason);
  } catch (e) {
    if (isTransactionBusy(e)) throw new ServiceBusyError();
    throw e;
  }
}

async function openWindowTx(ctx: AuthContext, id: string, reason: string) {
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT set_config('lock_timeout', ${LOCK_TIMEOUT}, true) AS lock_timeout`;
    await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtext(${WINDOW_LOCK}))`;
    // Supersede: a still-running window is closed by this Super Admin now; an expired one is closed at its expiry.
    const superseded = await tx.$queryRaw<{ id: string }[]>`
      UPDATE student_import_window
         SET closed_at = LEAST(clock_timestamp(), expires_at), closed_by_id = CASE WHEN expires_at > clock_timestamp() THEN ${ctx.userId} ELSE NULL END, updated_at = now()
       WHERE closed_at IS NULL
      RETURNING id`;
    const [row] = await tx.$queryRaw<{ opened_at: Date; expires_at: Date }[]>`
      INSERT INTO student_import_window (id, opened_by_id, reason, opened_at, expires_at, created_at, updated_at)
      VALUES (${id}, ${ctx.userId}, ${reason}, now(), now() + make_interval(mins => ${IMPORT_WINDOW_MINUTES}), now(), now())
      RETURNING opened_at, expires_at`;
    await audit(tx, actorOf(ctx), {
      action: "student.import_window.open",
      entityType: "StudentImportWindow",
      entityId: id,
      after: { openedById: ctx.userId, reason, openedAt: row!.opened_at.toISOString(), expiresAt: row!.expires_at.toISOString(), supersededIds: superseded.map((x) => x.id) },
    });
    return { id, openedAt: row!.opened_at, expiresAt: row!.expires_at };
  });
}

/** A Super Admin closes the window early (waits for an import in progress: the import holds the row FOR SHARE). */
export async function closeImportWindow(ctx: AuthContext, input: z.input<typeof closeImportWindowSchema>) {
  assertCanManageWindow(ctx);
  const { id } = closeImportWindowSchema.parse(input);
  try {
    return await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT set_config('lock_timeout', ${LOCK_TIMEOUT}, true) AS lock_timeout`;
      const [w] = await tx.$queryRaw<WindowRow[]>`SELECT id, opened_by_id, reason, opened_at, expires_at, closed_at, clock_timestamp() AS db_now FROM student_import_window WHERE id = ${id} FOR UPDATE`;
      if (!w) throw new NotFoundError("Import window not found.");
      if (w.closed_at !== null || w.expires_at.getTime() <= w.db_now.getTime()) throw new ConflictError("This import window has already closed.");
      const [row] = await tx.$queryRaw<{ closed_at: Date }[]>`UPDATE student_import_window SET closed_at = clock_timestamp(), closed_by_id = ${ctx.userId}, updated_at = now() WHERE id = ${id} RETURNING closed_at`;
      await audit(tx, actorOf(ctx), { action: "student.import_window.close", entityType: "StudentImportWindow", entityId: id, before: { expiresAt: w.expires_at.toISOString() }, after: { closedById: ctx.userId, closedAt: row!.closed_at.toISOString() } });
      return { closedAt: row!.closed_at };
    });
  } catch (e) {
    if (isTransactionBusy(e)) throw new ServiceBusyError();
    throw e;
  }
}

/** Sessions an import may target (not closed), newest first. */
export async function studentImportSessions(ctx: AuthContext) {
  assertCanImport(ctx);
  return prisma.academicSession.findMany({ where: { status: { not: "CLOSED" } }, orderBy: { startDate: "desc" }, take: 10, select: { id: true, name: true, status: true } });
}

const iso = (d: Date) => d.toISOString().slice(0, 10);

/** Everything the planner needs, bounded by what the file mentions (≤ 500 rows). */
async function planAgainstDb(db: Tx | typeof prisma, sessionId: string, rows: string[][], today: string): Promise<StudentImportPlan> {
  const look = studentImportLookups(rows);
  const names = [...new Set(look.people.map((p) => p.fullNameNormalized))];
  const [sections, students, guardians] = await Promise.all([
    db.section.findMany({
      where: { academicSessionId: sessionId },
      take: 500,
      select: { id: true, name: true, nameKey: true, code: true, capacity: true, isActive: true, class: { select: { code: true, isActive: true } }, _count: { select: { enrollments: { where: { status: "ACTIVE" } } } } },
    }),
    look.admissionNos.length || names.length
      ? db.student.findMany({
          // Admission numbers: removed records too (the unique index covers them). Names: live records only.
          where: { OR: [{ admissionNo: { in: look.admissionNos } }, { deletedAt: null, fullNameNormalized: { in: names } }] },
          take: 3000,
          select: { admissionNo: true, studentCode: true, fullNameNormalized: true, dob: true, deletedAt: true },
        })
      : Promise.resolve([]),
    look.phones.length ? db.guardian.findMany({ where: { deletedAt: null, phone: { in: look.phones } }, take: 3000, select: { id: true, name: true, phone: true } }) : Promise.resolve([]),
  ]);
  const plan = planStudentImport(rows, {
    sections: sections.map((s) => ({ id: s.id, classCode: s.class.code, nameKey: s.nameKey, label: s.code, capacity: s.capacity, activeCount: s._count.enrollments, usable: s.isActive && s.class.isActive })),
    existing: students.map((s) => ({ admissionNo: s.admissionNo, fullNameNormalized: s.fullNameNormalized, dob: iso(s.dob), studentCode: s.studentCode, deleted: s.deletedAt !== null })),
    guardians: guardians.map((g) => ({ id: g.id, nameKey: normalizeName(g.name), phone: g.phone })),
    today,
  });
  // Review 7F-M2 M1: a legacy number of the current format with a huge {SEQ} would push its counter out of range.
  const settings = await readAdmissionSettings(db as Tx);
  const format = settings.formats.admissionNo ?? DEFAULT_ADMISSION_NO_FORMAT;
  const known = await knownTokens(db, format);
  const tooBig = new Set(plan.students.filter((s) => (legacySequenceOf(s.admissionNo, format, settings.shortCode, known)?.seq ?? 0) > LEGACY_SEQ_MAX).map((s) => s.row));
  if (tooBig.size === 0) return plan;
  const kept = plan.students.filter((s) => !tooBig.has(s.row));
  return {
    ...plan,
    problems: [...plan.problems, ...[...tooBig].map((row) => ({ row, message: `This admission number looks like one the ERP generates, with a serial above ${LEGACY_SEQ_MAX.toLocaleString("en-IN")}. Check it for a typo.` }))].sort((a, b) => a.row - b.row),
    students: kept,
    counts: { ...plan.counts, students: kept.length },
  };
}

/** Review L1: real class codes / session names, so {CLASS} / {SESSION} in a legacy number split unambiguously. */
async function knownTokens(db: Tx | typeof prisma, format: string) {
  const [classes, sessions] = await Promise.all([
    /\{CLASS\}/.test(format) ? db.schoolClass.findMany({ select: { code: true }, take: 1000 }) : Promise.resolve([]),
    /\{SESSION\}/.test(format) ? db.academicSession.findMany({ select: { name: true }, take: 1000 }) : Promise.resolve([]),
  ]);
  return { classes: classes.map((c) => c.code), sessions: sessions.map((s) => s.name) };
}

async function sessionFor(db: Tx | typeof prisma, sessionId: string) {
  const s = await db.academicSession.findUnique({ where: { id: sessionId }, select: { id: true, name: true, status: true } });
  if (!s) throw new ValidationError("Choose the academic session.", [{ path: "sessionId", message: "Choose a session." }]);
  assertSessionWritable(s.status);
  return s;
}

/** Upload → preview. Writes nothing; the file is parsed in memory and not stored. */
export async function previewStudentImport(ctx: AuthContext, input: { sessionId: string; bytes: Uint8Array; fileName: string }) {
  assertCanImport(ctx);
  const session = await sessionFor(prisma, input.sessionId);
  const { format, rows } = await readTable(input.bytes, input.fileName);
  const plan = await planAgainstDb(prisma, session.id, rows, todayInTimeZone(await getSchoolTimezone()));
  const found = await openWindow(prisma, "none");
  const open = found && (await openerStillAuthorized(prisma, found.opened_by_id)) ? found : undefined;
  const windowProblem = importWindowProblem(facts(open), ctx.userId, open?.db_now ?? new Date());
  return { format, plan: summary(plan), sessionName: session.name, digest: tableDigest(rows), windowProblem, canConfirm: windowProblem === null && plan.fileProblem === null && plan.problems.length === 0 && plan.students.length > 0 };
}

/** What the preview page shows: counts, problems and, per row, only what identifies it (no dates of birth or phones). */
function summary(plan: StudentImportPlan) {
  return {
    fileProblem: plan.fileProblem,
    problems: plan.problems,
    counts: plan.counts,
    rows: plan.students.slice(0, 500).map((s) => ({ row: s.row, admissionNo: s.admissionNo, fullName: s.fullName, classCode: s.classCode })),
  };
}

/**
 * Confirm: the same file again (its digest must equal the previewed one), re-planned INSIDE the transaction against the
 * database as it is now. All rows or none; refused if any row has a problem.
 */
export async function confirmStudentImport(ctx: AuthContext, input: { sessionId: string; digest: string; bytes: Uint8Array; fileName: string }) {
  assertCanImport(ctx);
  const { rows } = await readTable(input.bytes, input.fileName);
  if (tableDigest(rows) !== input.digest) throw new ConflictError("This is not the file you checked. Check it again before importing.");
  const today = todayInTimeZone(await getSchoolTimezone());
  const actor = actorOf(ctx);
  try {
    return await prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT set_config('lock_timeout', ${LOCK_TIMEOUT}, true) AS lock_timeout`;
        await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtext(${IMPORT_LOCK}))`;
        // Owner decision 2026-12-15: only inside a Super Admin's open window, run by ANOTHER person. Held FOR SHARE so a
        // close waits for this import; checked again (database clock) just before commit — an expiry mid-way rolls back.
        const found = await openWindow(tx, "share");
        const window = found && (await openerStillAuthorized(tx, found.opened_by_id)) ? found : undefined;
        const windowProblem = importWindowProblem(facts(window), ctx.userId, window?.db_now ?? new Date());
        if (windowProblem || !window) throw new ForbiddenError(windowProblem ?? "Student import is closed.");
        if (window.opened_by_id === ctx.userId) throw new ForbiddenError("You opened the import window, so another person must run the import.");
        const batchId = newRowId();
        assertSessionWritable(await lockSessionShared(tx, input.sessionId));
        const session = await sessionFacts(tx, input.sessionId);
        // Review L2: the session's classes FOR SHARE (id order) so a class can't be deactivated mid-import; then the
        // sections (capacity), in id order — the same row locks a parallel approval takes.
        await tx.$queryRaw`SELECT id FROM school_class WHERE id IN (SELECT class_id FROM section WHERE academic_session_id = ${session.id}) ORDER BY id FOR SHARE`;
        const sectionIds = (await tx.section.findMany({ where: { academicSessionId: session.id }, take: 500, select: { id: true } })).map((s) => s.id).sort();
        if (sectionIds.length) await tx.$queryRaw`SELECT id FROM section WHERE id = ANY(${sectionIds}) ORDER BY id FOR UPDATE`;
        const plan = await planAgainstDb(tx, session.id, rows, today);
        if (plan.fileProblem) throw new ValidationError(plan.fileProblem);
        if (plan.problems.length) throw new ConflictError(`The file has ${plan.problems.length} problem row(s) now. Check the file again.`);
        if (plan.students.length === 0) throw new ConflictError("Every student in this file is already in the ERP. Nothing to import.");
        const written = await writeTx(tx, actor, session, plan, batchId);
        await auditMany(tx, actor, [
          {
            action: "student.import",
            entityType: "AcademicSession",
            entityId: session.id,
            after: {
              batchId,
              windowId: window.id,
              windowOpenedById: window.opened_by_id,
              importedById: ctx.userId,
              windowReason: window.reason,
              windowOpenedAt: window.opened_at.toISOString(),
              windowExpiresAt: window.expires_at.toISOString(),
              rows: plan.counts.rows, students: written.students, skipped: plan.counts.skipped, newGuardians: plan.counts.newGuardians, rollNumbersAppended: written.rollNumbers, studentCodeFrom: written.codes[0] ?? null, studentCodeTo: written.codes.at(-1) ?? null,
            },
          },
        ]);
        const [still] = await tx.$queryRaw<{ open: boolean }[]>`SELECT (closed_at IS NULL AND expires_at > clock_timestamp()) AS open FROM student_import_window WHERE id = ${window.id}`;
        if (!still?.open) throw new ForbiddenError("The import window expired before the import finished. Nothing was imported; ask a Super Admin to open a new window.");
        return { ...plan.counts, studentCodeFrom: written.codes[0] ?? null, studentCodeTo: written.codes.at(-1) ?? null };
      },
      { timeout: 60_000, maxWait: 10_000 },
    );
  } catch (e) {
    if (isTransactionBusy(e)) throw new ServiceBusyError();
    if (isUniqueViolationOf(e, { index: "student_admission_no_key", fields: ["admissionNo"] })) throw new ConflictError("An admission number in the file was just used by someone else. Check the file again.");
    throw e;
  }
}

async function writeTx(tx: Tx, actor: AuditActor, session: { id: string; name: string; startDate: Date; endDate: Date }, plan: StudentImportPlan, batchId: string) {
  const settings = await readAdmissionSettings(tx);
  const classes = await tx.schoolClass.findMany({ where: { code: { in: [...new Set(plan.students.map((s) => s.classCode))] } }, select: { code: true } });
  if (classes.length !== new Set(plan.students.map((s) => s.classCode)).size) throw new ConflictError("A class in the file changed while importing. Check the file again.");

  // ─── Sequences LAST (D11: keep the counter rows locked only for the inserts) ───
  // O32: legacy admission numbers are recorded verbatim; every counter the current format could have produced one of
  // them from is raised past it, so the ERP never generates an imported number again.
  const admissionFormat = settings.formats.admissionNo ?? DEFAULT_ADMISSION_NO_FORMAT;
  const floors = new Map<string, number>();
  // Review L1: {CLASS} / {SESSION} match only real class codes and session names, so the split is never ambiguous.
  const known = await knownTokens(tx, admissionFormat);
  for (const s of plan.students) {
    const legacy = legacySequenceOf(s.admissionNo, admissionFormat, settings.shortCode, known);
    if (!legacy) continue;
    if (legacy.seq > LEGACY_SEQ_MAX) throw new ConflictError("A legacy number in the file is too large. Check the file again.");
    for (const key of legacyKeys(ADMISSION_NO_SEQUENCE, admissionFormat, legacy)) floors.set(key, Math.max(floors.get(key) ?? 0, legacy.seq));
  }
  for (const [key, floor] of [...floors].sort(([a], [b]) => a.localeCompare(b))) await ensureSequenceAtLeast(tx, key, floor);
  // Student IDs: generated per (session, class) key in blocks, in file order within each key.
  const idPlans = new Map(
    [...new Set(plan.students.map((s) => s.classCode))].map((code) => [
      code,
      planPermanentIds({ studentIdFormat: settings.formats.studentId, admissionNoFormat: settings.formats.admissionNo, schoolCode: settings.shortCode, sessionName: session.name, sessionStart: session.startDate, classCode: code }).studentId,
    ]),
  );
  const byKey = new Map<string, number>();
  for (const s of plan.students) {
    const k = idPlans.get(s.classCode)!.key;
    byKey.set(k, (byKey.get(k) ?? 0) + 1);
  }
  const next = new Map<string, number>();
  for (const [key, n] of [...byKey].sort(([a], [b]) => a.localeCompare(b))) next.set(key, await nextSequenceBlock(tx, key, n));
  const codes = plan.students.map((s) => {
    const p = idPlans.get(s.classCode)!;
    const seq = next.get(p.key)!;
    next.set(p.key, seq + 1);
    return renderId(p, seq);
  });

  // ─── Inserts (app-side ids link the rows without relying on RETURNING order) ───
  // Review M1: always new guardians (siblings in the file share one); linking to an existing family is a manual step.
  const guardianIds = new Map(plan.guardians.map((g) => [g.key, newRowId()]));
  if (plan.guardians.length) await tx.guardian.createMany({ data: plan.guardians.map((g) => ({ id: guardianIds.get(g.key)!, name: g.name, phone: g.phone, email: g.email, occupation: g.occupation })) });
  const studentIds = plan.students.map(() => newRowId());
  const enrollmentIds = plan.students.map(() => newRowId());
  const d = (v: string) => new Date(`${v}T00:00:00.000Z`);
  await tx.student.createMany({
    data: plan.students.map((s, i) => ({
      id: studentIds[i]!,
      studentCode: codes[i]!,
      admissionNo: s.admissionNo,
      firstName: s.firstName,
      middleName: s.middleName,
      lastName: s.lastName,
      fullName: s.fullName,
      fullNameNormalized: s.fullNameNormalized,
      dob: d(s.dob),
      gender: s.gender,
      phone: s.phone,
      email: s.email,
      admissionDate: d(s.admissionDate),
      admittedSessionId: session.id,
    })),
  });
  await tx.studentGuardian.createMany({
    data: plan.students.flatMap((s, i) => s.guardians.map((g) => ({ studentId: studentIds[i]!, guardianId: guardianIds.get(g.key)!, relation: g.relation, isPrimary: g.isPrimary, isEmergencyContact: g.isPrimary }))),
  });
  // Enrolled from the admission date, or the session start for students admitted in an earlier year.
  const start = iso(session.startDate);
  await tx.studentEnrollment.createMany({
    data: plan.students.map((s, i) => ({ id: enrollmentIds[i]!, studentId: studentIds[i]!, academicSessionId: session.id, sectionId: s.sectionId, status: "ACTIVE" as const, enrolledOn: d(s.admissionDate > start ? s.admissionDate : start) })),
  });

  const entries: AuditEntry[] = [];
  plan.students.forEach((s, i) => {
    entries.push({ action: "student.create", entityType: "Student", entityId: studentIds[i]!, after: { studentCode: codes[i], admissionNo: s.admissionNo, source: "import", importBatchId: batchId, academicSessionId: session.id, status: "ACTIVE" } });
    entries.push({ action: "enrollment.create", entityType: "StudentEnrollment", entityId: enrollmentIds[i]!, after: { studentId: studentIds[i], academicSessionId: session.id, sectionId: s.sectionId, status: "ACTIVE", source: "import" } });
    for (const g of s.guardians) {
      entries.push({ action: "guardian.create", entityType: "Guardian", entityId: guardianIds.get(g.key)!, after: { studentId: studentIds[i], relation: g.relation, source: "import" } });
    }
  });
  await auditMany(tx, actor, entries);

  // D3: a FINALIZED section never re-sorts; imported students get the next numbers (sections are still locked).
  const finalized = new Set(
    (await tx.rollNumberBatch.findMany({ where: { sectionId: { in: [...new Set(plan.students.map((s) => s.sectionId))] }, status: "FINALIZED" }, select: { sectionId: true } })).map((b) => b.sectionId),
  );
  let rollNumbers = 0;
  for (let i = 0; i < plan.students.length; i++) {
    if (!finalized.has(plan.students[i]!.sectionId)) continue;
    if ((await appendRollNumberOnEnrollment(tx, actor, plan.students[i]!.sectionId, enrollmentIds[i]!)) !== null) rollNumbers++;
  }
  return { students: plan.students.length, codes, rollNumbers };
}
