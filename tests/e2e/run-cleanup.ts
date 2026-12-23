import type pg from "pg";
import { e2eSubjectMarkers, ONLY_MARKED_BUCKETS_SQL } from "./e2e-clients";
import { isRunId, runUsernamePrefix, type RunLedger } from "./run-ledger";

/**
 * Owner rule (2026-12-16, after KI-125): the e2e teardown removes ONLY the current run's rows, by exact id.
 *
 *   1. resolve — exact ids of everything this run created: the ledger's own rows (run-scoped ids), rows that reference
 *      them (written by the journeys through the UI), and rows created by this run's accounts (UI-created users and
 *      roles via their audited `*.create`, uploads, CMS content, import windows). No LIKE / regex / prefix deletes.
 *   2. verify — every account is this run's (ledger id + run id in the id + run username prefix); UI-created users and
 *      roles, import windows and role holders must be attributable to this run, else the cleanup STOPS (nothing deleted).
 *   3. delete — children first (order checked against the migrations' foreign keys by tests/unit/e2e-run-cleanup.test.ts),
 *      `DELETE … WHERE <key> = ANY($1)`, each count compared with the resolved count; any difference, or any foreign-key
 *      refusal (a row of someone else still pointing at a run row), throws and the caller rolls the transaction back.
 * audit_log is never deleted or changed (append-only); the teardown appends one summary row. Rate-limit buckets are
 * removed only for this run's account ids / usernames (exact hashed subjects), never by client IP (shared by runs).
 */
export type Db = Pick<pg.Client, "query">;

export interface CleanupStep {
  table: string;
  /** Column the delete matches with `= ANY($1)`. */
  column: string;
  values: string[];
  /** Rows the delete must remove (resolved in the same transaction). */
  expected: number;
  /** Optional statement run right before the delete (transaction-local maintenance switch). */
  before?: string;
  /** Optional statement run right after it, in the same transaction. */
  after?: string;
}

export class CleanupStopped extends Error {
  override name = "CleanupStopped";
}

const uniq = (xs: readonly (string | null | undefined)[]) => [...new Set(xs.filter((x): x is string => typeof x === "string" && x.length > 0))];

async function ids(db: Db, sql: string, params: unknown[]): Promise<string[]> {
  return uniq((await db.query<{ id: string | null }>(sql, params)).rows.map((r) => r.id));
}
async function count(db: Db, table: string, column: string, values: string[]): Promise<number> {
  if (!values.length) return 0;
  return (await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM "${table}" WHERE "${column}" = ANY($1)`, [values])).rows[0]!.n;
}

/** The ledger's ids of one table (all already validated to carry the run id). */
const L = (ledger: RunLedger, table: string) => ledger.rows[table] ?? [];

/**
 * Resolves and verifies the plan. Read only. Throws CleanupStopped when ownership of any row can't be established.
 * Returns the ordered delete steps (children first) and the accounts that will be removed.
 */
export async function planRunCleanup(db: Db, ledger: RunLedger): Promise<{ steps: CleanupStep[]; users: string[]; usernames: string[] }> {
  const run = ledger.runId;
  for (const id of [...ledger.accounts, ...Object.values(ledger.rows).flat()]) if (!isRunId(id, run)) throw new CleanupStopped(`ledger id ${id} does not carry run ${run}; nothing deleted`);

  // ── accounts: the ledger's (verified by username too) + the ones they created through the UI (audited user.create).
  const ledgerAccounts = (await db.query<{ id: string; username: string }>(`SELECT id, username FROM "user" WHERE id = ANY($1)`, [ledger.accounts])).rows;
  for (const a of ledgerAccounts) if (!a.username.startsWith(runUsernamePrefix(run))) throw new CleanupStopped(`account ${a.id} is in the ledger but its username is not this run's; nothing deleted`);
  const createdIds = await ids(db, `SELECT DISTINCT entity_id AS id FROM audit_log WHERE action = 'user.create' AND entity_type = 'User' AND actor_id = ANY($1)`, [ledger.accounts]);
  const uiAccounts = createdIds.length ? (await db.query<{ id: string; username: string }>(`SELECT id, username FROM "user" WHERE id = ANY($1)`, [createdIds])).rows : [];
  for (const u of uiAccounts) if (!u.username.startsWith("e2e-")) throw new CleanupStopped(`user ${u.id} was created by this run's account but is not an e2e account; nothing deleted`);
  const users = uniq([...ledgerAccounts.map((a) => a.id), ...uiAccounts.map((u) => u.id)]);
  const usernames = [...ledgerAccounts, ...uiAccounts].map((u) => u.username);

  // ── roles created through the UI by this run's accounts (admin.spec deletes its role; a failed run may leave it).
  const roleCandidates = await ids(db, `SELECT DISTINCT entity_id AS id FROM audit_log WHERE action = 'role.create' AND entity_type = 'Role' AND actor_id = ANY($1)`, [users]);
  const roles = roleCandidates.length ? (await db.query<{ id: string; key: string; is_system: boolean }>(`SELECT id, key, is_system FROM role WHERE id = ANY($1)`, [roleCandidates])).rows : [];
  for (const r of roles) if (r.is_system || !r.key.startsWith("E2E_")) throw new CleanupStopped(`role ${r.id} was created by this run but is not an e2e role; nothing deleted`);
  const roleIds = roles.map((r) => r.id);
  const foreignHolders = roleIds.length ? (await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM user_role WHERE role_id = ANY($1) AND NOT (user_id = ANY($2))`, [roleIds, users])).rows[0]!.n : 0;
  if (foreignHolders) throw new CleanupStopped(`an e2e role of this run is held by ${foreignHolders} account(s) outside the run; nothing deleted`);

  // ── students: the ledger's + students created through the UI in this run's own sessions (student import).
  const sessions = L(ledger, "academic_session");
  const fixtureStudents = L(ledger, "student");
  const imported = await ids(db, `SELECT id FROM student WHERE admitted_session_id = ANY($1) AND NOT (id = ANY($2))`, [sessions, fixtureStudents]);
  const students = uniq([...fixtureStudents, ...imported]);
  // Guardians of imported students are removed only when no student outside this run still links them.
  const importedGuardians = imported.length
    ? await ids(db, `SELECT DISTINCT sg.guardian_id AS id FROM student_guardian sg WHERE sg.student_id = ANY($1) AND NOT EXISTS (SELECT 1 FROM student_guardian o WHERE o.guardian_id = sg.guardian_id AND NOT (o.student_id = ANY($2)))`, [imported, students])
    : [];
  const guardians = uniq([...L(ledger, "guardian"), ...importedGuardians]);

  // ── import windows: opened by this run (a window someone else opened is never ours, even if a run account closed it).
  const windows = (await db.query<{ id: string; opened_by_id: string | null }>(`SELECT id, opened_by_id FROM student_import_window WHERE opened_by_id = ANY($1) OR closed_by_id = ANY($1)`, [users])).rows;
  for (const w of windows) if (!w.opened_by_id || !users.includes(w.opened_by_id)) throw new CleanupStopped(`import window ${w.id} was not opened by this run; nothing deleted`);

  // ── rows written through the UI that hang off this run's rows.
  const certAll = (await db.query<{ id: string; document_id: string | null; duplicate_of_id: string | null }>(`SELECT id, document_id, duplicate_of_id FROM certificate WHERE student_id = ANY($1)`, [students])).rows;
  const certDocs = uniq(certAll.map((c) => c.document_id));
  const docFiles = await ids(db, `SELECT file_id AS id FROM generated_document WHERE id = ANY($1)`, [certDocs]);
  const loans = await ids(db, `SELECT id FROM library_loan WHERE copy_id = ANY($1) OR academic_session_id = ANY($2)`, [L(ledger, "library_copy"), sessions]);
  const fines = await ids(db, `SELECT id FROM library_fine WHERE loan_id = ANY($1)`, [loans]);
  const items = L(ledger, "inventory_item");
  const movesRev = await ids(db, `SELECT id FROM inventory_movement WHERE item_id = ANY($1) AND reverses_id IS NOT NULL`, [items]);
  const moves = await ids(db, `SELECT id FROM inventory_movement WHERE item_id = ANY($1) AND reverses_id IS NULL`, [items]);
  const assets = L(ledger, "asset");
  const uploads = await ids(db, `SELECT id FROM stored_file WHERE uploaded_by_id = ANY($1)`, [users]);
  const schoolDocsNewer = await ids(db, `SELECT id FROM school_document WHERE file_id = ANY($1) AND supersedes_id IS NOT NULL`, [uploads]);
  const schoolDocs = await ids(db, `SELECT id FROM school_document WHERE file_id = ANY($1) AND supersedes_id IS NULL`, [uploads]);
  const sheets = await ids(db, `SELECT id FROM marks_sheet WHERE exam_subject_id = ANY($1)`, [L(ledger, "exam_subject")]);
  const marks = await ids(db, `SELECT id FROM examination_marks WHERE marks_sheet_id = ANY($1)`, [sheets]);
  const charges = await ids(db, `SELECT id FROM student_fee_charge WHERE student_id = ANY($1)`, [students]);
  const allocations = await ids(db, `SELECT id FROM student_transport WHERE student_id = ANY($1) OR route_id = ANY($2)`, [students, L(ledger, "transport_route")]);
  const enrollments = await ids(db, `SELECT id FROM student_enrollment WHERE student_id = ANY($1)`, [students]);
  // CMS content created by this run's accounts (website.spec; also standard pages an e2e editor's visit created).
  const albums = await ids(db, `SELECT id FROM cms_gallery_album WHERE created_by_id = ANY($1)`, [users]);
  const images = await ids(db, `SELECT id FROM cms_gallery_image WHERE album_id = ANY($1)`, [albums]);
  const downloads = await ids(db, `SELECT id FROM cms_download WHERE created_by_id = ANY($1)`, [users]);
  const posts = await ids(db, `SELECT id FROM cms_post WHERE created_by_id = ANY($1)`, [users]);
  const pages = await ids(db, `SELECT id FROM cms_page WHERE created_by_id = ANY($1)`, [users]);
  const sectionsCms = await ids(db, `SELECT id FROM cms_section WHERE page_id = ANY($1)`, [pages]);
  const files = uniq([...docFiles, ...uploads]);

  const byId = (table: string, values: string[], before?: string, after?: string): CleanupStep => ({ table, column: "id", values, expected: values.length, before, after });
  const byKey = async (table: string, column: string, values: string[]): Promise<CleanupStep> => ({ table, column, values, expected: await count(db, table, column, values) });

  const steps: CleanupStep[] = [
    // The UI audit's own records (audit-records-fixture.ts): ledger ids only.
    byId("assistant_knowledge", L(ledger, "assistant_knowledge")),
    byId("admission_enquiry", L(ledger, "admission_enquiry")),
    byId("admission_application", L(ledger, "admission_application")),
    byId("notice", L(ledger, "notice")),
    byId("school_event", L(ledger, "school_event")),
    byId("fee_invoice_item", L(ledger, "fee_invoice_item")),
    // A receipt can't be deleted by design (trigger). As in the fee integration suites, the trigger is off only for this
    // exact-id delete, inside the cleanup transaction; a rollback puts it back too.
    byId("fee_payment", L(ledger, "fee_payment"), `ALTER TABLE "fee_payment" DISABLE TRIGGER "fee_payment_immutable"`, `ALTER TABLE "fee_payment" ENABLE TRIGGER "fee_payment_immutable"`),
    byId("fee_invoice", L(ledger, "fee_invoice")),
    byId("certificate", certAll.filter((c) => c.duplicate_of_id).map((c) => c.id)),
    byId("certificate", certAll.filter((c) => !c.duplicate_of_id).map((c) => c.id)),
    byId("generated_document", certDocs),
    byId("student_fee_charge", charges, `SELECT set_config('school_erp.allow_library_charge_delete', 'on', true)`),
    byId("fee_category", L(ledger, "fee_category")),
    byId("library_fine", fines),
    byId("library_loan", loans),
    byId("library_copy", L(ledger, "library_copy")),
    byId("library_book", L(ledger, "library_book")),
    byId("library_category", L(ledger, "library_category")),
    byId("inventory_movement", movesRev),
    byId("inventory_movement", moves),
    await byKey("inventory_stock", "item_id", items), // keyed by (item, location): this run's items only
    byId("inventory_item", items),
    await byKey("asset_event", "asset_id", assets),
    await byKey("asset_disposal", "asset_id", assets),
    await byKey("asset_maintenance", "asset_id", assets),
    byId("asset", assets),
    byId("inventory_category", L(ledger, "inventory_category")),
    byId("inventory_location", L(ledger, "inventory_location")),
    byId("school_document", schoolDocsNewer),
    byId("school_document", schoolDocs),
    byId("student_import_window", windows.map((w) => w.id)),
    byId("cms_gallery_image", images),
    byId("cms_gallery_album", albums),
    byId("cms_download", downloads),
    byId("cms_post", posts),
    byId("cms_section", sectionsCms),
    byId("cms_page", pages),
    byId("examination_marks", marks),
    byId("marks_sheet", sheets),
    byId("exam_subject", L(ledger, "exam_subject")),
    byId("examination", L(ledger, "examination")),
    byId("grade_band", L(ledger, "grade_band")),
    byId("grade_scale", L(ledger, "grade_scale")),
    byId("class_subject", L(ledger, "class_subject")),
    byId("subject", L(ledger, "subject")),
    byId("student_transport", allocations),
    byId("transport_stop", L(ledger, "transport_stop")),
    byId("transport_route", L(ledger, "transport_route")),
    byId("transport_fare_slab", L(ledger, "transport_fare_slab")),
    byId("transport_crew", L(ledger, "transport_crew")),
    byId("transport_vehicle", L(ledger, "transport_vehicle")),
    byId("fee_installment", L(ledger, "fee_installment")),
    byId("student_enrollment", enrollments),
    byId("section", L(ledger, "section")),
    byId("school_class", L(ledger, "school_class")),
    await byKey("session", "user_id", users),
    await byKey("account_activation", "user_id", users),
    // Holders of this run's roles are all run accounts (verified above), so this also clears those role links.
    await byKey("user_role", "user_id", users),
    await byKey("role_permission", "role_id", roleIds),
    byId("role", roleIds),
    byId("user", users),
    // After the accounts: "user".employee_id → employee is RESTRICT.
    byId("payroll_slip", L(ledger, "payroll_slip")),
    byId("payroll_run", L(ledger, "payroll_run")),
    byId("employee_salary", L(ledger, "employee_salary")),
    byId("salary_structure", L(ledger, "salary_structure")),
    byId("employee", L(ledger, "employee")),
    byId("designation", L(ledger, "designation")),
    byId("department", L(ledger, "department")),
    await byKey("student_guardian", "student_id", students),
    byId("guardian", guardians),
    byId("student", students),
    byId("academic_session", sessions),
    byId("stored_file", files),
  ];
  // A ledger row already gone (removed by its spec, or consumed by a journey) is simply not counted.
  for (const s of steps) if (s.column === "id") s.expected = await count(db, s.table, "id", s.values);
  return { steps, users, usernames };
}

/** Runs the plan inside the CALLER's transaction. Throws CleanupStopped on any count difference (caller rolls back). */
export async function executeRunCleanup(db: Db, steps: CleanupStep[]): Promise<Record<string, number>> {
  const removed: Record<string, number> = {};
  for (const s of steps) {
    if (!s.values.length || s.expected === 0) continue;
    if (s.before) await db.query(s.before);
    const n = (await db.query(`DELETE FROM "${s.table}" WHERE "${s.column}" = ANY($1)`, [s.values])).rowCount ?? 0;
    if (s.after) await db.query(s.after);
    if (n !== s.expected) throw new CleanupStopped(`${s.table}: removed ${n}, expected ${s.expected} — rolled back, nothing deleted`);
    removed[s.table] = (removed[s.table] ?? 0) + n;
  }
  return removed;
}

/** Rows of this run still present (fresh resolve; read only). 0 after a successful cleanup. */
export async function countRunLeftovers(db: Db, ledger: RunLedger): Promise<Record<string, number>> {
  const { steps } = await planRunCleanup(db, ledger);
  const out: Record<string, number> = {};
  for (const s of steps) if (s.expected) out[s.table] = (out[s.table] ?? 0) + s.expected;
  return out;
}

/**
 * The whole teardown cleanup in ONE transaction: Super Admin guard lock first (ADR-025), plan (verify), delete, this
 * run's rate-limit buckets, one appended audit row. Any stop or error rolls everything back and rethrows.
 */
export async function cleanupRun(db: Db, ledger: RunLedger, opts: { sessionSecret?: string; actorLabel: string }): Promise<Record<string, number>> {
  await db.query("BEGIN");
  try {
    await db.query(`SELECT pg_advisory_xact_lock(hashtext('school_erp.super_admin_guard'))`);
    const { steps, users, usernames } = await planRunCleanup(db, ledger);
    const removed = await executeRunCleanup(db, steps);
    if (opts.sessionSecret) {
      const r = await db.query(ONLY_MARKED_BUCKETS_SQL, [e2eSubjectMarkers(opts.sessionSecret, [...users, ...usernames])]);
      removed.rate_limit_bucket = r.rowCount ?? 0;
    }
    await db.query(`INSERT INTO audit_log (actor_label, action, entity_type, after) VALUES ($1, 'user.delete', 'User', $2)`, [opts.actorLabel, JSON.stringify({ e2eRun: ledger.runId, e2eAccountsRemoved: removed.user ?? 0 })]);
    await db.query("COMMIT");
    return removed;
  } catch (e) {
    await db.query("ROLLBACK").catch(() => undefined);
    throw e;
  }
}

/** Read only: e2e-looking rows NOT of this run (earlier runs' preserved leftovers), for the report. Never deleted. */
export async function countOtherRunsLeftovers(db: Db, ledger: RunLedger): Promise<{ accounts: number; sessions: number }> {
  const accounts = (await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM "user" WHERE username LIKE 'e2e-%' AND NOT starts_with(username, $1)`, [runUsernamePrefix(ledger.runId)])).rows[0]!.n;
  const sessions = (await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM academic_session WHERE name LIKE 'E2E-%' AND NOT (id = ANY($1))`, [L(ledger, "academic_session")])).rows[0]!.n;
  return { accounts, sessions };
}
