import { randomBytes, randomInt } from "node:crypto";
import { formatActivationCode, generateActivationCode, hashActivationCode, UNUSABLE_PASSWORD_HASH } from "../../src/lib/auth/activation-code";
import type { Db } from "./run-cleanup";
import type { LedgerBuilder } from "./run-ledger";

/**
 * Phase 6A-M4 — a synthetic family per browser project for the portal journey (tests/e2e/portal.spec.ts): one academic
 * session "E2E-…", two guardians "E2E Parent …", one child each, and a PARENT account for family A (awaiting activation
 * with a fresh code, or already activated for the UI audit). Created inside global-setup's guarded transaction (S-06).
 * Every row gets a run-scoped id recorded in the run ledger; run-cleanup.ts removes them. Synthetic data only.
 */
export interface PortalFixture {
  username: string;
  /** Formatted activation code (plain text only in playwright/.cache, git-ignored); empty when created activated. */
  code: string;
  dob: string;
  childName: string;
  ownStudentId: string;
  otherStudentId: string;
  sessionId: string;
}

// Clearly synthetic: Indian mobiles start with 6–9 and no STD code starts "10", so "103…" is never a real number.
const phone = () => `103${String(randomInt(0, 1e7)).padStart(7, "0")}`;

export async function createPortalFixture(
  client: Db,
  ledger: LedgerBuilder,
  project: string,
  parentRoleId: string,
  activated?: { passwordHash: string },
): Promise<PortalFixture> {
  const tag = randomBytes(3).toString("hex").toUpperCase();
  const sessionId = ledger.id("academic_session");
  await client.query(`INSERT INTO academic_session (id, name, start_date, end_date, status, updated_at) VALUES ($1, $2, DATE '2030-04-01', DATE '2031-03-31', 'ACTIVE', now())`, [sessionId, `E2E-${project}-${tag}`]);
  const student = async (first: string, dob: string) => {
    const sid = ledger.id("student");
    const full = `${first} E2E`;
    await client.query(
      `INSERT INTO student (id, student_code, admission_no, first_name, last_name, full_name, full_name_normalized, dob, gender, admission_date, admitted_session_id, updated_at)
       VALUES ($1, $2, $3, $4, 'E2E', $5, $6, $7::date, 'FEMALE', DATE '2030-06-01', $8, now())`,
      [sid, `E2E-${tag}-${first.slice(0, 3).toUpperCase()}`, `E2EADM-${tag}-${first.slice(0, 3).toUpperCase()}`, first, full, full.toLowerCase(), dob, sessionId],
    );
    return sid;
  };
  const guardian = async (name: string) => {
    const gid = ledger.id("guardian");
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
  const userId = ledger.accountId();
  const username = ledger.username(`parent-${project}`);
  if (activated) {
    // KI-031 UI audit: already activated (the run's password, consent recorded), so every portal page opens directly.
    await client.query(
      `INSERT INTO "user" (id, username, display_name, password_hash, guardian_id, privacy_consent_at, privacy_consent_version, updated_at) VALUES ($1, $2, $3, $4, $5, now(), 'e2e', now())`,
      [userId, username, `E2E Parent A ${tag}`, activated.passwordHash, gA],
    );
  } else {
    await client.query(`INSERT INTO "user" (id, username, display_name, password_hash, guardian_id, updated_at) VALUES ($1, $2, $3, $4, $5, now())`, [userId, username, `E2E Parent A ${tag}`, UNUSABLE_PASSWORD_HASH, gA]);
  }
  await client.query(`INSERT INTO user_role (user_id, role_id) VALUES ($1, $2)`, [userId, parentRoleId]);
  await client.query(`INSERT INTO audit_log (actor_label, action, entity_type, entity_id, after) VALUES ('system:e2e-setup', 'user.create', 'User', $1, $2)`, [userId, JSON.stringify({ username, roleKeys: ["PARENT"], e2e: true, run: ledger.runId })]);
  let code = "";
  if (!activated) {
    const raw = generateActivationCode();
    await client.query(`INSERT INTO account_activation (id, user_id, code_hash, channel, expires_at, updated_at) VALUES ($1, $2, $3, 'SLIP', now() + interval '1 day', now())`, [ledger.id("account_activation"), userId, hashActivationCode(raw)]);
    code = formatActivationCode(raw);
  }
  return { username, code, dob: "2016-03-04", childName: "Asha E2E", ownStudentId, otherStudentId, sessionId };
}

export interface EnrolledChild {
  sessionId: string;
  classId: string;
  sectionId: string;
  classCode: string;
  routeId: string;
  stopId: string;
}

/**
 * KI-031 UI audit: enrolls a fixture child (ACTIVE) in a synthetic class + section of its fixture session, so the child
 * is in the audience of whole-school notices and the portal notice page can be opened; plus the marks-sheet and
 * transport rows the audit pages need. Run-scoped ids only (recorded in the ledger).
 */
export async function enrollFixtureChild(client: Db, ledger: LedgerBuilder, child: { studentId: string; sessionId: string }): Promise<EnrolledChild> {
  const tag = randomBytes(3).toString("hex").toUpperCase();
  const { sessionId, studentId } = child;
  const classId = ledger.id("school_class");
  const sectionId = ledger.id("section");
  const classCode = `E2E${tag}`;
  await client.query(`INSERT INTO school_class (id, code, name, name_key, numeric_level, updated_at) VALUES ($1, $2, $3::text, lower($3::text), 1, now())`, [classId, classCode, `E2E Audit Class ${tag}`]);
  await client.query(`INSERT INTO section (id, academic_session_id, class_id, name, name_key, code, capacity, updated_at) VALUES ($1, $2, $3, 'A', 'a', $4, 40, now())`, [sectionId, sessionId, classId, `E2E${tag}-A`]);
  await client.query(`INSERT INTO student_enrollment (id, student_id, academic_session_id, section_id, status, enrolled_on, updated_at) VALUES ($1, $2, $3, $4, 'ACTIVE', DATE '2030-06-01', now())`, [ledger.id("student_enrollment"), studentId, sessionId, sectionId]);
  // Marks sheet page (needs ?es=<exam subject>&section=<section>): one subject of the class in an exam open for marks entry.
  const subjectId = ledger.id("subject");
  const classSubjectId = ledger.id("class_subject");
  const scaleId = ledger.id("grade_scale");
  const examId = ledger.id("examination");
  await client.query(`INSERT INTO subject (id, code, name, name_key, updated_at) VALUES ($1, $2, $3::text, lower($3::text), now())`, [subjectId, `E2E${tag}`, `E2E Audit Subject ${tag}`]);
  await client.query(`INSERT INTO class_subject (id, academic_session_id, class_id, subject_id, updated_at) VALUES ($1, $2, $3, $4, now())`, [classSubjectId, sessionId, classId, subjectId]);
  await client.query(`INSERT INTO grade_scale (id, name, name_key, updated_at) VALUES ($1, $2::text, lower($2::text), now())`, [scaleId, `E2E Audit Scale ${tag}`]);
  await client.query(`INSERT INTO grade_band (id, scale_id, min_percent, grade, updated_at) VALUES ($1, $2, 0, 'A', now())`, [ledger.id("grade_band"), scaleId]);
  await client.query(`INSERT INTO examination (id, academic_session_id, name, name_key, grade_scale_id, status, updated_at) VALUES ($1, $2, $3::text, lower($3::text), $4, 'MARKS_ENTRY', now())`, [examId, sessionId, `E2E Audit Exam ${tag}`, scaleId]);
  await client.query(`INSERT INTO exam_subject (id, academic_session_id, examination_id, class_subject_id, max_theory, updated_at) VALUES ($1, $2, $3, $4, 100, now())`, [ledger.id("exam_subject"), sessionId, examId, classSubjectId]);
  // Phase 7A-M6: the transport detail pages (vehicle, crew, route, manifest) need one of each. The child is NOT allocated
  // here: transport.spec allocates through the UI and checks the charge on the fees page (one un-invoiced installment).
  const vehicleId = ledger.id("transport_vehicle");
  const crewId = ledger.id("transport_crew");
  const slabId = ledger.id("transport_fare_slab");
  const routeId = ledger.id("transport_route");
  const stopId = ledger.id("transport_stop");
  await client.query(`INSERT INTO transport_vehicle (id, registration_no, label, kind, seating_capacity, ownership, updated_at) VALUES ($1, $2, $3, 'VAN', 10, 'OWNED', now())`, [vehicleId, `E2E${tag}`, `E2E Audit Bus ${tag}`]);
  await client.query(`INSERT INTO transport_crew (id, role, external_name, updated_at) VALUES ($1, 'ATTENDANT', $2, now())`, [crewId, `E2E Audit Attendant ${tag}`]);
  await client.query(`INSERT INTO transport_fare_slab (id, academic_session_id, name, name_key, amount, updated_at) VALUES ($1, $2, $3::text, lower($3::text), 500, now())`, [slabId, sessionId, `E2E Audit Zone ${tag}`]);
  await client.query(`INSERT INTO transport_route (id, academic_session_id, code, name, vehicle_id, attendant_crew_id, updated_at) VALUES ($1, $2, $3, $4, $5, $6, now())`, [routeId, sessionId, `E2E${tag}`, `E2E Audit Route ${tag}`, vehicleId, crewId]);
  await client.query(`INSERT INTO transport_stop (id, route_id, academic_session_id, name, sequence, fare_slab_id, updated_at) VALUES ($1, $2, $3, 'E2E Audit Stop', 1, $4, now())`, [stopId, routeId, sessionId, slabId]);
  await client.query(`INSERT INTO fee_installment (id, academic_session_id, name, name_key, due_on, updated_at) VALUES ($1, $2, $3::text, lower($3::text), DATE '2030-07-10', now())`, [ledger.id("fee_installment"), sessionId, `E2E Audit Installment ${tag}`]);
  return { sessionId, classId, sectionId, classCode, routeId, stopId };
}
