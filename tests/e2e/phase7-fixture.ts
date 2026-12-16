import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type pg from "pg";
import { E2E_USERS_WHERE, FIXTURE_ID_RE } from "./e2e-clients";
import { isSnapshot, planRestore, snapshotOf, type SettingsRow } from "./phase7-settings-plan";

/**
 * Phase 7 closure — fixture of the 7B–7F journeys (tests/e2e/phase7.spec.ts), created inside global-setup's guarded
 * transaction on the Test branch (S-06) in the ui-audit family's session "E2E-ui-audit-…":
 * - a second Super Admin `e2e-p7-checker` (maker-checker partner: TC preparer, disposal proposer, import-window opener);
 * - Dina (ACTIVE, library borrower) and Cora (WITHDRAWN, enrollment LEFT, still allocated to the fixture route → TC
 *   clearance warning) in the family child's section;
 * - one library book + copy, a consumable item (no stock: the journey receives it through the UI), an asset IN_STORE.
 * Every row has a fixture id (FIXTURE_ID_RE) and "E2E" names. Rows the journeys write through the UI (loans, fines,
 * LIBRARY charges, certificates + PDFs, stock movements, disposals, school documents, imported students, the import
 * window) have ordinary ids: `removePhase7Fixtures` finds them through the fixture rows / E2E sessions / names.
 * The school settings the journeys switch (current session, library rules, certificate formats) are saved to
 * playwright/.cache and put back by the spec, or by global-teardown / the next setup if a run was interrupted.
 */
export const P7_CHECKER = "e2e-p7-checker";
export const P7_SETTINGS_FILE = "playwright/.cache/phase7-settings.json";
const fid = () => `e2e${randomBytes(10).toString("hex")}`;
const fixtureSessions = `SELECT id FROM academic_session WHERE name LIKE 'E2E-%' AND id ~ $1`;

export interface Phase7Fixture {
  tag: string;
  sessionId: string;
  classCode: string;
  dina: { id: string; code: string; name: string };
  cora: { id: string; code: string; name: string };
  accessionNo: string;
  bookTitle: string;
  itemId: string;
  locationName: string;
  assetId: string;
  assetTag: string;
}

export async function createPhase7Fixture(client: pg.Client, args: { familyStudentId: string; superAdminRoleId: string; passwordHash: string; actorLabel: string }): Promise<Phase7Fixture> {
  const tag = randomBytes(3).toString("hex").toUpperCase();
  const { rows } = await client.query<{ session_id: string; section_id: string; class_code: string }>(
    `SELECT e.academic_session_id AS session_id, e.section_id, c.code AS class_code FROM student_enrollment e JOIN section s ON s.id = e.section_id JOIN school_class c ON c.id = s.class_id
      WHERE e.student_id = $1 AND e.id ~ $2`,
    [args.familyStudentId, FIXTURE_ID_RE],
  );
  const { session_id: sessionId, section_id: sectionId, class_code: classCode } = rows[0]!;

  // Maker-checker partner (Super Admin, ready to sign in with the run's password).
  const checkerId = fid();
  await client.query(`INSERT INTO "user" (id, username, display_name, password_hash, must_change_password, updated_at) VALUES ($1, $2, 'E2E P7 Checker', $3, false, now())`, [checkerId, P7_CHECKER, args.passwordHash]);
  await client.query(`INSERT INTO user_role (user_id, role_id) VALUES ($1, $2)`, [checkerId, args.superAdminRoleId]);
  await client.query(`INSERT INTO audit_log (actor_label, action, entity_type, entity_id, after) VALUES ($1, 'user.create', 'User', $2, $3)`, [args.actorLabel, checkerId, JSON.stringify({ username: P7_CHECKER, roleKeys: ["SUPER_ADMIN"], e2e: true })]);

  const student = async (first: string, status: "ACTIVE" | "WITHDRAWN") => {
    const id = fid();
    const code = `E2E-${tag}-${first.slice(0, 3).toUpperCase()}`;
    const name = `${first} E2E`;
    await client.query(
      `INSERT INTO student (id, student_code, admission_no, first_name, last_name, full_name, full_name_normalized, dob, gender, admission_date, admitted_session_id, status, updated_at)
       VALUES ($1, $2, $3, $4, 'E2E', $5::text, lower($5::text), DATE '2016-02-03', 'FEMALE', DATE '2030-06-01', $6, $7, now())`,
      [id, code, `E2EADM-${tag}-${first.slice(0, 3).toUpperCase()}`, first, name, sessionId, status],
    );
    await client.query(
      `INSERT INTO student_enrollment (id, student_id, academic_session_id, section_id, status, enrolled_on, left_on, updated_at) VALUES ($1, $2, $3, $4, $5, DATE '2030-06-01', $6, now())`,
      [fid(), id, sessionId, sectionId, status === "ACTIVE" ? "ACTIVE" : "LEFT", status === "ACTIVE" ? null : "2030-12-01"],
    );
    return { id, code, name };
  };
  const dina = await student("Dina", "ACTIVE");
  const cora = await student("Cora", "WITHDRAWN");
  // Cora left but is still allocated to the fixture route: the TC's clearance panel shows "Transport: still allocated".
  const { rows: route } = await client.query<{ route_id: string; stop_id: string }>(
    `SELECT r.id AS route_id, st.id AS stop_id FROM transport_route r JOIN transport_stop st ON st.route_id = r.id WHERE r.academic_session_id = $1 AND r.id ~ $2 AND r.name LIKE 'E2E Audit Route %' LIMIT 1`,
    [sessionId, FIXTURE_ID_RE],
  );
  await client.query(
    `INSERT INTO student_transport (id, student_id, academic_session_id, route_id, stop_id, mode, start_on, status, updated_at) VALUES ($1, $2, $3, $4, $5, 'BOTH', DATE '2030-06-01', 'LIVE', now())`,
    [fid(), cora.id, sessionId, route[0]!.route_id, route[0]!.stop_id],
  );

  // Library: one book, one copy.
  const [libCat, book, copy] = [fid(), fid(), fid()];
  const bookTitle = `E2E P7 Book ${tag}`;
  const accessionNo = `E2EP7${tag}`;
  await client.query(`INSERT INTO library_category (id, name, name_key, updated_at) VALUES ($1, $2::text, lower($2::text), now())`, [libCat, `E2E P7 Category ${tag}`]);
  await client.query(`INSERT INTO library_book (id, title, title_key, authors, category_id, updated_at) VALUES ($1, $2::text, lower($2::text), 'E2E Author', $3, now())`, [book, bookTitle, libCat]);
  await client.query(`INSERT INTO library_copy (id, book_id, accession_no, updated_at) VALUES ($1, $2, $3, now())`, [copy, book, accessionNo]);

  // Inventory: a consumable item (stock received in the journey), a location, an asset in store.
  const [consCat, assetCat, loc, item, asset] = [fid(), fid(), fid(), fid(), fid()];
  const locationName = `E2E P7 Store ${tag}`;
  const assetTag = `E2E-P7-${tag}`;
  await client.query(`INSERT INTO inventory_category (id, name, name_key, kind, updated_at) VALUES ($1, $2::text, lower($2::text), 'CONSUMABLE', now())`, [consCat, `E2E P7 Stationery ${tag}`]);
  await client.query(`INSERT INTO inventory_category (id, name, name_key, kind, updated_at) VALUES ($1, $2::text, lower($2::text), 'ASSET', now())`, [assetCat, `E2E P7 Furniture ${tag}`]);
  await client.query(`INSERT INTO inventory_location (id, name, name_key, kind, updated_at) VALUES ($1, $2::text, lower($2::text), 'STORE', now())`, [loc, locationName]);
  await client.query(`INSERT INTO inventory_item (id, category_id, name, name_key, unit, updated_at) VALUES ($1, $2, $3::text, lower($3::text), 'box', now())`, [item, consCat, `E2E P7 Chalk ${tag}`]);
  await client.query(`INSERT INTO asset (id, asset_tag, category_id, name, location_id, updated_at) VALUES ($1, $2, $3, $4, $5, now())`, [asset, assetTag, assetCat, `E2E P7 Bench ${tag}`, loc]);

  return { tag, sessionId, classCode, dina, cora, accessionNo, bookTitle, itemId: item, locationName, assetId: asset, assetTag };
}

// ───────────────────────── school settings switched by the journeys ─────────────────────────

const readRow = async (client: pg.Client): Promise<SettingsRow> => {
  const { rows } = await client.query<{ current_academic_session_id: string | null; features: unknown; id_formats: unknown }>(`SELECT current_academic_session_id, features, id_formats FROM school_setting WHERE id = 'default' FOR UPDATE`);
  return { currentAcademicSessionId: rows[0]!.current_academic_session_id, features: rows[0]!.features, idFormats: rows[0]!.id_formats };
};

/**
 * Switches the settings the journeys need and records, per setting, the value before and the exact value set
 * (security review L1). A snapshot left by an interrupted run is first restored compare-and-set.
 */
export async function applyPhase7Settings(client: pg.Client, f: { sessionId: string; tag: string }): Promise<void> {
  await restorePhase7Settings(client);
  const before = await readRow(client);
  const library = { loanRules: { STUDENT: { maxOpen: 2, loanDays: 14, renewals: 1 }, EMPLOYEE: null }, fines: { perDay: "2.00", graceDays: 0, cap: null, staffFines: false } };
  await client.query(
    `UPDATE school_setting SET current_academic_session_id = $1,
            features = jsonb_set(jsonb_set(coalesce(features, '{}'::jsonb), '{library}', $2::jsonb), '{certificates}', coalesce(features->'certificates', '{}'::jsonb) || '{"tcRequiresClearance": false}'::jsonb),
            id_formats = coalesce(id_formats, '{}'::jsonb) || $3::jsonb, updated_at = now()
      WHERE id = 'default'`,
    [f.sessionId, JSON.stringify(library), JSON.stringify({ certBonafide: `B${f.tag}/{SEQ:4}`, certTransfer: `T${f.tag}/{SEQ:4}` })],
  );
  writeFileSync(P7_SETTINGS_FILE, JSON.stringify(snapshotOf(before, await readRow(client))), { encoding: "utf8" });
}

/**
 * Puts back each switched setting that still holds the value the run set; a setting changed since is left alone and
 * reported. No-op without the snapshot file; the file is removed afterwards. An unreadable / old-format file is
 * removed without writing anything.
 */
export async function restorePhase7Settings(client: pg.Client): Promise<boolean> {
  if (!existsSync(P7_SETTINGS_FILE)) return false;
  let snapshot: unknown;
  try {
    snapshot = JSON.parse(readFileSync(P7_SETTINGS_FILE, "utf8"));
  } catch {
    snapshot = null;
  }
  if (!isSnapshot(snapshot)) {
    console.warn("[e2e] phase7 settings snapshot unreadable or from an older format — removed, school settings NOT changed; check them by hand");
    rmSync(P7_SETTINGS_FILE, { force: true });
    return false;
  }
  const plan = planRestore(snapshot, await readRow(client));
  if (plan.restored.length) {
    await client.query(`UPDATE school_setting SET current_academic_session_id = $1, features = $2::jsonb, id_formats = $3::jsonb, updated_at = now() WHERE id = 'default'`, [
      plan.row.currentAcademicSessionId,
      JSON.stringify(plan.row.features),
      JSON.stringify(plan.row.idFormats),
    ]);
  }
  if (plan.skipped.length) console.warn(`[e2e] phase7 settings changed since the run switched them, left as they are: ${plan.skipped.join(", ")}`);
  rmSync(P7_SETTINGS_FILE, { force: true });
  return plan.restored.length > 0;
}

// ───────────────────────── removal ─────────────────────────

/**
 * Removes what the Phase 7 journeys and fixture left — call inside a transaction, BEFORE the e2e users are deleted
 * (student_import_window.opened_by_id is RESTRICT) and before removePortalFixtures (certificates, loans and library
 * charges hold the fixture students). LIBRARY fee charges are deleted with the transaction-local maintenance switch
 * (test clean-up only, as in the integration suites).
 */
export async function removePhase7Fixtures(client: pg.Client): Promise<void> {
  const P = [FIXTURE_ID_RE];
  const sessionStudents = `SELECT id FROM student WHERE admitted_session_id IN (${fixtureSessions})`;
  // Certificates (duplicates first: CHECK certificate_duplicate), their documents and PDFs.
  const { rows: certs } = await client.query<{ id: string; document_id: string | null }>(`SELECT id, document_id FROM certificate WHERE student_id IN (${sessionStudents})`, P);
  const docIds = certs.map((c) => c.document_id).filter((x): x is string => !!x);
  await client.query(`DELETE FROM certificate WHERE student_id IN (${sessionStudents}) AND duplicate_of_id IS NOT NULL`, P);
  await client.query(`DELETE FROM certificate WHERE student_id IN (${sessionStudents})`, P);
  const { rows: files } = await client.query<{ file_id: string | null }>(`DELETE FROM generated_document WHERE id = ANY($1) RETURNING file_id`, [docIds]);
  await client.query(`DELETE FROM stored_file WHERE id = ANY($1)`, [files.map((f) => f.file_id).filter(Boolean)]);
  // Library: LIBRARY charges (maintenance switch), fines, loans, then the fixture copy / book / category.
  const p7Copies = `SELECT c.id FROM library_copy c JOIN library_book b ON b.id = c.book_id WHERE b.id ~ $1 AND b.title LIKE 'E2E P7 Book %'`;
  await client.query(`SELECT set_config('school_erp.allow_library_charge_delete', 'on', true)`);
  await client.query(`DELETE FROM student_fee_charge WHERE source = 'LIBRARY' AND academic_session_id IN (${fixtureSessions})`, P);
  await client.query(`DELETE FROM library_fine WHERE loan_id IN (SELECT id FROM library_loan WHERE academic_session_id IN (${fixtureSessions}) OR copy_id IN (${p7Copies}))`, P);
  await client.query(`DELETE FROM library_loan WHERE academic_session_id IN (${fixtureSessions}) OR copy_id IN (${p7Copies})`, P);
  await client.query(`DELETE FROM library_copy WHERE id IN (${p7Copies})`, P);
  await client.query(`DELETE FROM library_book WHERE id ~ $1 AND title LIKE 'E2E P7 Book %'`, P);
  await client.query(`DELETE FROM library_category WHERE id ~ $1 AND name LIKE 'E2E P7 Category %' AND NOT EXISTS (SELECT 1 FROM library_book b WHERE b.category_id = library_category.id)`, P);
  // Inventory: movements / stock of the fixture item, events / disposals / maintenance of the fixture asset.
  const p7Items = `SELECT id FROM inventory_item WHERE id ~ $1 AND name LIKE 'E2E P7 Chalk %'`;
  const p7Assets = `SELECT id FROM asset WHERE id ~ $1 AND asset_tag LIKE 'E2E-P7-%'`;
  await client.query(`DELETE FROM inventory_movement WHERE item_id IN (${p7Items}) AND reverses_id IS NOT NULL`, P);
  await client.query(`DELETE FROM inventory_movement WHERE item_id IN (${p7Items})`, P);
  await client.query(`DELETE FROM inventory_stock WHERE item_id IN (${p7Items})`, P);
  await client.query(`DELETE FROM inventory_item WHERE id IN (${p7Items})`, P);
  await client.query(`DELETE FROM asset_event WHERE asset_id IN (${p7Assets})`, P);
  await client.query(`DELETE FROM asset_disposal WHERE asset_id IN (${p7Assets})`, P);
  await client.query(`DELETE FROM asset_maintenance WHERE asset_id IN (${p7Assets})`, P);
  await client.query(`DELETE FROM asset WHERE id IN (${p7Assets})`, P);
  await client.query(`DELETE FROM inventory_category WHERE id ~ $1 AND name LIKE 'E2E P7 %' AND NOT EXISTS (SELECT 1 FROM inventory_item i WHERE i.category_id = inventory_category.id) AND NOT EXISTS (SELECT 1 FROM asset a WHERE a.category_id = inventory_category.id)`, P);
  await client.query(`DELETE FROM inventory_location WHERE id ~ $1 AND name LIKE 'E2E P7 Store %' AND NOT EXISTS (SELECT 1 FROM inventory_stock s WHERE s.location_id = inventory_location.id) AND NOT EXISTS (SELECT 1 FROM asset a WHERE a.location_id = inventory_location.id)`, P);
  // School documents uploaded by the journey (newest version first: supersedes_id is RESTRICT), then their files.
  // Title AND uploader: only documents an e2e account uploaded (security review L2). Runs before the e2e users go.
  const p7DocOwned = `file_id IN (SELECT f.id FROM stored_file f WHERE f.uploaded_by_id IN (SELECT id FROM "user" WHERE ${E2E_USERS_WHERE}))`;
  const { rows: sdocs } = await client.query<{ file_id: string }>(`DELETE FROM school_document WHERE title LIKE 'E2E P7 Doc %' AND ${p7DocOwned} AND supersedes_id IS NOT NULL RETURNING file_id`, P);
  const { rows: sdocs2 } = await client.query<{ file_id: string }>(`DELETE FROM school_document WHERE title LIKE 'E2E P7 Doc %' AND ${p7DocOwned} RETURNING file_id`, P);
  await client.query(`DELETE FROM stored_file WHERE id = ANY($1)`, [[...sdocs, ...sdocs2].map((r) => r.file_id)]);
  // Students imported by the journey (ordinary ids; admission numbers E2EIMP-…, in an E2E session) and their guardians.
  const imported = `SELECT id FROM student WHERE admission_no LIKE 'E2EIMP-%' AND admitted_session_id IN (${fixtureSessions})`;
  const { rows: g } = await client.query<{ guardian_id: string }>(`DELETE FROM student_guardian WHERE student_id IN (${imported}) RETURNING guardian_id`, P);
  await client.query(`DELETE FROM student_enrollment WHERE student_id IN (${imported})`, P);
  await client.query(`DELETE FROM student WHERE id IN (${imported})`, P);
  await client.query(`DELETE FROM guardian WHERE id = ANY($1) AND NOT EXISTS (SELECT 1 FROM student_guardian sg WHERE sg.guardian_id = guardian.id)`, [g.map((r) => r.guardian_id)]);
  // Import windows opened or closed by e2e accounts (RESTRICT to "user").
  await client.query(`DELETE FROM student_import_window WHERE opened_by_id IN (SELECT id FROM "user" WHERE ${E2E_USERS_WHERE}) OR closed_by_id IN (SELECT id FROM "user" WHERE ${E2E_USERS_WHERE})`, P);
}

/** Leftover counters for global-teardown's read-only cleanup check. $1 = FIXTURE_ID_RE. */
export const PHASE7_LEFTOVER_SQL: Record<string, string> = {
  p7Certificates: `SELECT count(*)::int AS n FROM certificate WHERE student_id IN (SELECT id FROM student WHERE admitted_session_id IN (${fixtureSessions}))`,
  p7LibraryLoans: `SELECT count(*)::int AS n FROM library_loan WHERE academic_session_id IN (${fixtureSessions})`,
  p7LibraryBooks: `SELECT count(*)::int AS n FROM library_book WHERE id ~ $1 AND title LIKE 'E2E P7 Book %'`,
  p7InventoryItems: `SELECT count(*)::int AS n FROM inventory_item WHERE id ~ $1 AND name LIKE 'E2E P7 Chalk %'`,
  p7Assets: `SELECT count(*)::int AS n FROM asset WHERE id ~ $1 AND asset_tag LIKE 'E2E-P7-%'`,
  p7SchoolDocuments: `SELECT count(*)::int AS n FROM school_document WHERE title LIKE 'E2E P7 Doc %'`,
  p7ImportedStudents: `SELECT count(*)::int AS n FROM student WHERE admission_no LIKE 'E2EIMP-%'`,
};
