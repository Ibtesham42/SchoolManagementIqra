import { randomBytes, randomInt } from "node:crypto";
import type pg from "pg";
import { FIXTURE_ID_RE } from "./e2e-clients";
import { formatActivationCode, generateActivationCode, hashActivationCode, UNUSABLE_PASSWORD_HASH } from "../../src/lib/auth/activation-code";

/**
 * Phase 6A-M4 — a synthetic family per browser project for the portal journey (tests/e2e/portal.spec.ts): one academic
 * session "E2E-…", two guardians "E2E Parent …", one child each, and a PARENT account (not activated) for family A
 * with a fresh activation code. Created inside global-setup's guarded transaction (S-06); removed by global-teardown
 * (after the e2e users). Synthetic data only.
 */
export interface PortalFixture {
  username: string;
  /** Formatted activation code (plain text only in playwright/.cache, git-ignored). */
  code: string;
  dob: string;
  childName: string;
  ownStudentId: string;
  otherStudentId: string;
}

const id = () => `e2e${randomBytes(10).toString("hex")}`;
// Clearly synthetic: Indian mobiles start with 6–9 and no STD code starts "10", so "103…" is never a real number.
const phone = () => `103${String(randomInt(0, 1e7)).padStart(7, "0")}`;

export async function createPortalFixture(client: pg.Client, project: string, parentRoleId: string): Promise<PortalFixture> {
  const tag = randomBytes(3).toString("hex").toUpperCase();
  const sessionId = id();
  await client.query(`INSERT INTO academic_session (id, name, start_date, end_date, status, updated_at) VALUES ($1, $2, DATE '2030-04-01', DATE '2031-03-31', 'ACTIVE', now())`, [sessionId, `E2E-${project}-${tag}`]);
  const student = async (first: string, dob: string) => {
    const sid = id();
    const full = `${first} E2E`;
    await client.query(
      `INSERT INTO student (id, student_code, admission_no, first_name, last_name, full_name, full_name_normalized, dob, gender, admission_date, admitted_session_id, updated_at)
       VALUES ($1, $2, $3, $4, 'E2E', $5, $6, $7::date, 'FEMALE', DATE '2030-06-01', $8, now())`,
      [sid, `E2E-${tag}-${first.slice(0, 3).toUpperCase()}`, `E2EADM-${tag}-${first.slice(0, 3).toUpperCase()}`, first, full, full.toLowerCase(), dob, sessionId],
    );
    return sid;
  };
  const guardian = async (name: string) => {
    const gid = id();
    await client.query(`INSERT INTO guardian (id, name, phone, updated_at) VALUES ($1, $2, $3, now())`, [gid, name, phone()]);
    return gid;
  };
  const ownStudentId = await student("Asha", "2016-03-04");
  const otherStudentId = await student("Bela", "2016-07-08");
  const gA = await guardian(`E2E Parent A ${tag}`);
  const gB = await guardian(`E2E Parent B ${tag}`);
  for (const [s, g] of [[ownStudentId, gA], [otherStudentId, gB]]) {
    await client.query(`INSERT INTO student_guardian (student_id, guardian_id, relation, is_primary, is_emergency_contact) VALUES ($1, $2, 'MOTHER', true, true)`, [s, g]);
  }
  const userId = id();
  const username = `e2e-parent-${project}`;
  await client.query(`INSERT INTO "user" (id, username, display_name, password_hash, guardian_id, updated_at) VALUES ($1, $2, $3, $4, $5, now())`, [userId, username, `E2E Parent A ${tag}`, UNUSABLE_PASSWORD_HASH, gA]);
  await client.query(`INSERT INTO user_role (user_id, role_id) VALUES ($1, $2)`, [userId, parentRoleId]);
  await client.query(`INSERT INTO audit_log (actor_label, action, entity_type, entity_id, after) VALUES ('system:e2e-setup', 'user.create', 'User', $1, $2)`, [userId, JSON.stringify({ username, roleKeys: ["PARENT"], e2e: true })]);
  const code = generateActivationCode();
  await client.query(`INSERT INTO account_activation (id, user_id, code_hash, channel, expires_at, updated_at) VALUES ($1, $2, $3, 'SLIP', now() + interval '1 day', now())`, [id(), userId, hashActivationCode(code)]);
  return { username, code: formatActivationCode(code), dob: "2016-03-04", childName: "Asha E2E", ownStudentId, otherStudentId };
}

/**
 * KI-031 UI audit: enrolls a fixture child (ACTIVE) in a synthetic class + section of its fixture session, so the child
 * is in the audience of whole-school notices and the portal notice page can be opened. Fixture ids and "E2E" codes
 * only; removed by removePortalFixtures.
 */
export async function enrollFixtureChild(client: pg.Client, studentId: string): Promise<void> {
  const tag = randomBytes(3).toString("hex").toUpperCase();
  const [classId, sectionId] = [id(), id()];
  const { rows } = await client.query<{ sid: string }>(`SELECT admitted_session_id AS sid FROM student WHERE id = $1 AND id ~ $2`, [studentId, FIXTURE_ID_RE]);
  const sessionId = rows[0]!.sid;
  await client.query(`INSERT INTO school_class (id, code, name, name_key, numeric_level, updated_at) VALUES ($1, $2, $3::text, lower($3::text), 1, now())`, [classId, `E2E${tag}`, `E2E Audit Class ${tag}`]);
  await client.query(`INSERT INTO section (id, academic_session_id, class_id, name, name_key, code, capacity, updated_at) VALUES ($1, $2, $3, 'A', 'a', $4, 40, now())`, [sectionId, sessionId, classId, `E2E${tag}-A`]);
  await client.query(`INSERT INTO student_enrollment (id, student_id, academic_session_id, section_id, status, enrolled_on, updated_at) VALUES ($1, $2, $3, $4, 'ACTIVE', DATE '2030-06-01', now())`, [id(), studentId, sessionId, sectionId]);
  // Marks sheet page (needs ?es=<exam subject>&section=<section>): one subject of the class in an exam open for marks entry.
  const [subjectId, classSubjectId, scaleId, examId] = [id(), id(), id(), id()];
  await client.query(`INSERT INTO subject (id, code, name, name_key, updated_at) VALUES ($1, $2, $3::text, lower($3::text), now())`, [subjectId, `E2E${tag}`, `E2E Audit Subject ${tag}`]);
  await client.query(`INSERT INTO class_subject (id, academic_session_id, class_id, subject_id, updated_at) VALUES ($1, $2, $3, $4, now())`, [classSubjectId, sessionId, classId, subjectId]);
  await client.query(`INSERT INTO grade_scale (id, name, name_key, updated_at) VALUES ($1, $2::text, lower($2::text), now())`, [scaleId, `E2E Audit Scale ${tag}`]);
  await client.query(`INSERT INTO grade_band (id, scale_id, min_percent, grade, updated_at) VALUES ($1, $2, 0, 'A', now())`, [id(), scaleId]);
  await client.query(`INSERT INTO examination (id, academic_session_id, name, name_key, grade_scale_id, status, updated_at) VALUES ($1, $2, $3::text, lower($3::text), $4, 'MARKS_ENTRY', now())`, [examId, sessionId, `E2E Audit Exam ${tag}`, scaleId]);
  await client.query(`INSERT INTO exam_subject (id, academic_session_id, examination_id, class_subject_id, max_theory, updated_at) VALUES ($1, $2, $3, $4, 100, now())`, [id(), sessionId, examId, classSubjectId]);
  // Phase 7A-M6: the transport detail pages (vehicle, crew, route, manifest) need one of each. The child is NOT allocated
  // here: transport.spec allocates through the UI and checks the charge on the fees page (one un-invoiced installment).
  const [vehicleId, crewId, slabId, routeId, stopId] = [id(), id(), id(), id(), id()];
  await client.query(`INSERT INTO transport_vehicle (id, registration_no, label, kind, seating_capacity, ownership, updated_at) VALUES ($1, $2, $3, 'VAN', 10, 'OWNED', now())`, [vehicleId, `E2E${tag}`, `E2E Audit Bus ${tag}`]);
  await client.query(`INSERT INTO transport_crew (id, role, external_name, updated_at) VALUES ($1, 'ATTENDANT', $2, now())`, [crewId, `E2E Audit Attendant ${tag}`]);
  await client.query(`INSERT INTO transport_fare_slab (id, academic_session_id, name, name_key, amount, updated_at) VALUES ($1, $2, $3::text, lower($3::text), 500, now())`, [slabId, sessionId, `E2E Audit Zone ${tag}`]);
  await client.query(`INSERT INTO transport_route (id, academic_session_id, code, name, vehicle_id, attendant_crew_id, updated_at) VALUES ($1, $2, $3, $4, $5, $6, now())`, [routeId, sessionId, `E2E${tag}`, `E2E Audit Route ${tag}`, vehicleId, crewId]);
  await client.query(`INSERT INTO transport_stop (id, route_id, academic_session_id, name, sequence, fare_slab_id, updated_at) VALUES ($1, $2, $3, 'E2E Audit Stop', 1, $4, now())`, [stopId, routeId, sessionId, slabId]);
  await client.query(`INSERT INTO fee_installment (id, academic_session_id, name, name_key, due_on, updated_at) VALUES ($1, $2, $3::text, lower($3::text), DATE '2030-07-10', now())`, [id(), sessionId, `E2E Audit Installment ${tag}`]);
}

/** Removes every e2e family (call after the e2e users are deleted: user.guardian_id is RESTRICT). */
export async function removePortalFixtures(client: pg.Client): Promise<number> {
  const { rows } = await client.query<{ id: string }>(`SELECT id FROM student WHERE id ~ $1 AND admitted_session_id IN (SELECT id FROM academic_session WHERE name LIKE 'E2E-%' AND id ~ $1)`, [FIXTURE_ID_RE]); // review L3: fixture ids only
  const studentIds = rows.map((r) => r.id);
  // KI-031 audit fixture (enrollFixtureChild), children first: exam rows of fixture sessions, enrollments, sections, classes.
  const fixtureSessions = `SELECT id FROM academic_session WHERE name LIKE 'E2E-%' AND id ~ $1`;
  // KI-119 marks-xlsx.spec saves a mark through the UI (ordinary ids): scoped by the fixture exam subjects (RESTRICT FKs → first).
  await client.query(`DELETE FROM examination_marks WHERE marks_sheet_id IN (SELECT ms.id FROM marks_sheet ms WHERE ms.exam_subject_id IN (SELECT id FROM exam_subject WHERE id ~ $1 AND academic_session_id IN (${fixtureSessions})))`, [FIXTURE_ID_RE]);
  await client.query(`DELETE FROM marks_sheet WHERE exam_subject_id IN (SELECT id FROM exam_subject WHERE id ~ $1 AND academic_session_id IN (${fixtureSessions}))`, [FIXTURE_ID_RE]);
  await client.query(`DELETE FROM exam_subject WHERE id ~ $1 AND academic_session_id IN (${fixtureSessions})`, [FIXTURE_ID_RE]);
  await client.query(`DELETE FROM examination WHERE id ~ $1 AND name LIKE 'E2E Audit Exam %' AND academic_session_id IN (${fixtureSessions})`, [FIXTURE_ID_RE]);
  await client.query(`DELETE FROM grade_band WHERE id ~ $1 AND scale_id IN (SELECT id FROM grade_scale WHERE id ~ $1 AND name LIKE 'E2E Audit Scale %')`, [FIXTURE_ID_RE]);
  await client.query(`DELETE FROM grade_scale WHERE id ~ $1 AND name LIKE 'E2E Audit Scale %' AND NOT EXISTS (SELECT 1 FROM examination e WHERE e.grade_scale_id = grade_scale.id)`, [FIXTURE_ID_RE]);
  await client.query(`DELETE FROM class_subject WHERE id ~ $1 AND academic_session_id IN (${fixtureSessions})`, [FIXTURE_ID_RE]);
  await client.query(`DELETE FROM subject WHERE id ~ $1 AND name LIKE 'E2E Audit Subject %' AND NOT EXISTS (SELECT 1 FROM class_subject c WHERE c.subject_id = subject.id)`, [FIXTURE_ID_RE]);
  // Phase 7A-M6 transport fixture (children first; vehicle / crew only when no route still uses them).
  // Rows written through the UI (transport.spec) have ordinary ids: scoped by fixture student and fixture session instead.
  await client.query(`DELETE FROM student_fee_charge WHERE student_id = ANY($2) AND academic_session_id IN (${fixtureSessions})`, [FIXTURE_ID_RE, studentIds]);
  await client.query(`DELETE FROM fee_installment WHERE id ~ $1 AND name LIKE 'E2E Audit Installment %' AND academic_session_id IN (${fixtureSessions})`, [FIXTURE_ID_RE]);
  await client.query(`DELETE FROM student_transport WHERE student_id = ANY($2) AND academic_session_id IN (${fixtureSessions})`, [FIXTURE_ID_RE, studentIds]);
  await client.query(`DELETE FROM transport_stop WHERE id ~ $1 AND academic_session_id IN (${fixtureSessions})`, [FIXTURE_ID_RE]);
  await client.query(`DELETE FROM transport_route WHERE id ~ $1 AND name LIKE 'E2E Audit Route %' AND academic_session_id IN (${fixtureSessions})`, [FIXTURE_ID_RE]);
  await client.query(`DELETE FROM transport_fare_slab WHERE id ~ $1 AND name LIKE 'E2E Audit Zone %' AND academic_session_id IN (${fixtureSessions})`, [FIXTURE_ID_RE]);
  await client.query(`DELETE FROM transport_crew WHERE id ~ $1 AND external_name LIKE 'E2E Audit Attendant %' AND NOT EXISTS (SELECT 1 FROM transport_route r WHERE r.driver_crew_id = transport_crew.id OR r.attendant_crew_id = transport_crew.id)`, [FIXTURE_ID_RE]);
  await client.query(`DELETE FROM transport_vehicle WHERE id ~ $1 AND label LIKE 'E2E Audit Bus %' AND NOT EXISTS (SELECT 1 FROM transport_route r WHERE r.vehicle_id = transport_vehicle.id)`, [FIXTURE_ID_RE]);
  await client.query(`DELETE FROM student_enrollment WHERE student_id = ANY($1) AND id ~ $2`, [studentIds, FIXTURE_ID_RE]);
  await client.query(`DELETE FROM section WHERE id ~ $1 AND code LIKE 'E2E%' AND academic_session_id IN (SELECT id FROM academic_session WHERE name LIKE 'E2E-%' AND id ~ $1)`, [FIXTURE_ID_RE]);
  await client.query(`DELETE FROM school_class WHERE id ~ $1 AND name LIKE 'E2E Audit Class %' AND NOT EXISTS (SELECT 1 FROM section s WHERE s.class_id = school_class.id)`, [FIXTURE_ID_RE]);
  const { rows: g } = await client.query<{ guardian_id: string }>(`SELECT DISTINCT guardian_id FROM student_guardian WHERE student_id = ANY($1)`, [studentIds]);
  await client.query(`DELETE FROM student_guardian WHERE student_id = ANY($1)`, [studentIds]);
  await client.query(`DELETE FROM guardian WHERE id = ANY($1) AND id ~ $2 AND name LIKE 'E2E Parent %'`, [g.map((r) => r.guardian_id), FIXTURE_ID_RE]);
  await client.query(`DELETE FROM student WHERE id = ANY($1)`, [studentIds]);
  await client.query(`DELETE FROM academic_session WHERE name LIKE 'E2E-%' AND id ~ $1`, [FIXTURE_ID_RE]);
  return studentIds.length;
}
