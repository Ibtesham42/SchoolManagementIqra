import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import type pg from "pg";
import { isSnapshot, planRestore, snapshotOf, type SettingsRow } from "./phase7-settings-plan";
import type { EnrolledChild } from "./portal-fixture";
import type { Db } from "./run-cleanup";
import type { LedgerBuilder } from "./run-ledger";

/**
 * Phase 7 closure — fixture of the 7B–7F journeys (tests/e2e/phase7.spec.ts), created inside global-setup's guarded
 * transaction on the Test branch (S-06) in the ui-audit family's session "E2E-ui-audit-…":
 * - a second Super Admin `e2e-<run>-p7-checker` (maker-checker partner: TC preparer, disposal proposer, import-window opener);
 * - Dina (ACTIVE, library borrower) and Cora (WITHDRAWN, enrollment LEFT, still allocated to the fixture route → TC
 *   clearance warning) in the family child's section;
 * - one library book + copy, a consumable item (no stock: the journey receives it through the UI), an asset IN_STORE.
 * Every row gets a run-scoped id recorded in the run ledger. Rows the journeys write through the UI (loans, fines,
 * LIBRARY charges, certificates + PDFs, stock movements, disposals, school documents, imported students, the import
 * window) have ordinary ids: run-cleanup.ts finds them through this run's fixture rows and accounts only.
 * The school settings the journeys switch (current session, library rules, certificate formats) are saved to
 * playwright/.cache and put back by the spec, or by global-teardown / the next setup if a run was interrupted.
 */
export const P7_SETTINGS_FILE = "playwright/.cache/phase7-settings.json";

export interface Phase7Fixture {
  tag: string;
  checker: string;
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

export async function createPhase7Fixture(client: Db, ledger: LedgerBuilder, args: { child: EnrolledChild; superAdminRoleId: string; passwordHash: string; actorLabel: string }): Promise<Phase7Fixture> {
  const tag = randomBytes(3).toString("hex").toUpperCase();
  const { sessionId, sectionId, classCode, routeId, stopId } = args.child;

  // Maker-checker partner (Super Admin, ready to sign in with the run's password).
  const checkerId = ledger.accountId();
  const checker = ledger.username("p7-checker");
  await client.query(`INSERT INTO "user" (id, username, display_name, password_hash, must_change_password, updated_at) VALUES ($1, $2, 'E2E P7 Checker', $3, false, now())`, [checkerId, checker, args.passwordHash]);
  await client.query(`INSERT INTO user_role (user_id, role_id) VALUES ($1, $2)`, [checkerId, args.superAdminRoleId]);
  await client.query(`INSERT INTO audit_log (actor_label, action, entity_type, entity_id, after) VALUES ($1, 'user.create', 'User', $2, $3)`, [args.actorLabel, checkerId, JSON.stringify({ username: checker, roleKeys: ["SUPER_ADMIN"], e2e: true, run: ledger.runId })]);

  const student = async (first: string, status: "ACTIVE" | "WITHDRAWN") => {
    const id = ledger.id("student");
    const code = `E2E-${tag}-${first.slice(0, 3).toUpperCase()}`;
    const name = `${first} E2E`;
    await client.query(
      `INSERT INTO student (id, student_code, admission_no, first_name, last_name, full_name, full_name_normalized, dob, gender, admission_date, admitted_session_id, status, updated_at)
       VALUES ($1, $2, $3, $4, 'E2E', $5::text, lower($5::text), DATE '2016-02-03', 'FEMALE', DATE '2030-06-01', $6, $7, now())`,
      [id, code, `E2EADM-${tag}-${first.slice(0, 3).toUpperCase()}`, first, name, sessionId, status],
    );
    await client.query(
      `INSERT INTO student_enrollment (id, student_id, academic_session_id, section_id, status, enrolled_on, left_on, updated_at) VALUES ($1, $2, $3, $4, $5, DATE '2030-06-01', $6, now())`,
      [ledger.id("student_enrollment"), id, sessionId, sectionId, status === "ACTIVE" ? "ACTIVE" : "LEFT", status === "ACTIVE" ? null : "2030-12-01"],
    );
    return { id, code, name };
  };
  const dina = await student("Dina", "ACTIVE");
  const cora = await student("Cora", "WITHDRAWN");
  // Cora left but is still allocated to the fixture route: the TC's clearance panel shows "Transport: still allocated".
  await client.query(
    `INSERT INTO student_transport (id, student_id, academic_session_id, route_id, stop_id, mode, start_on, status, updated_at) VALUES ($1, $2, $3, $4, $5, 'BOTH', DATE '2030-06-01', 'LIVE', now())`,
    [ledger.id("student_transport"), cora.id, sessionId, routeId, stopId],
  );

  // Library: one book, one copy.
  const [libCat, book, copy] = [ledger.id("library_category"), ledger.id("library_book"), ledger.id("library_copy")];
  const bookTitle = `E2E P7 Book ${tag}`;
  const accessionNo = `E2EP7${tag}`;
  await client.query(`INSERT INTO library_category (id, name, name_key, updated_at) VALUES ($1, $2::text, lower($2::text), now())`, [libCat, `E2E P7 Category ${tag}`]);
  await client.query(`INSERT INTO library_book (id, title, title_key, authors, category_id, updated_at) VALUES ($1, $2::text, lower($2::text), 'E2E Author', $3, now())`, [book, bookTitle, libCat]);
  await client.query(`INSERT INTO library_copy (id, book_id, accession_no, updated_at) VALUES ($1, $2, $3, now())`, [copy, book, accessionNo]);

  // Inventory: a consumable item (stock received in the journey), a location, an asset in store.
  const [consCat, assetCat] = [ledger.id("inventory_category"), ledger.id("inventory_category")];
  const [loc, item, asset] = [ledger.id("inventory_location"), ledger.id("inventory_item"), ledger.id("asset")];
  const locationName = `E2E P7 Store ${tag}`;
  const assetTag = `E2E-P7-${tag}`;
  await client.query(`INSERT INTO inventory_category (id, name, name_key, kind, updated_at) VALUES ($1, $2::text, lower($2::text), 'CONSUMABLE', now())`, [consCat, `E2E P7 Stationery ${tag}`]);
  await client.query(`INSERT INTO inventory_category (id, name, name_key, kind, updated_at) VALUES ($1, $2::text, lower($2::text), 'ASSET', now())`, [assetCat, `E2E P7 Furniture ${tag}`]);
  await client.query(`INSERT INTO inventory_location (id, name, name_key, kind, updated_at) VALUES ($1, $2::text, lower($2::text), 'STORE', now())`, [loc, locationName]);
  await client.query(`INSERT INTO inventory_item (id, category_id, name, name_key, unit, updated_at) VALUES ($1, $2, $3::text, lower($3::text), 'box', now())`, [item, consCat, `E2E P7 Chalk ${tag}`]);
  await client.query(`INSERT INTO asset (id, asset_tag, category_id, name, location_id, updated_at) VALUES ($1, $2, $3, $4, $5, now())`, [asset, assetTag, assetCat, `E2E P7 Bench ${tag}`, loc]);

  return { tag, checker, sessionId, classCode, dina, cora, accessionNo, bookTitle, itemId: item, locationName, assetId: asset, assetTag };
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
