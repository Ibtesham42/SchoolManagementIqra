/**
 * Integration fixture (not a *.test.ts file): since Phase 3A M3b (H4) a class teacher's account must be linked
 * to an ACTIVE, TEACHING employee. Suites that assign class teachers call `linkTeachingEmployee` for those users
 * with `{ ledger }` (exact-id cleanup, 2026-12-20): the fixture rows it creates are recorded and removed by exact id
 * (`staffFixtureSteps`, or the run closure). The former prefix-based remover is gone.
 * Synthetic data only; direct fixture writes (the HR services are tested in hr-*.test.ts).
 */
import { Prisma } from "@/generated/prisma/client";
import { clearColumnStep, idStep, type CleanupStep } from "./run-cleanup";
import type { RunLedger, SqlRunner } from "./run-ledger";

type Prisma = (typeof import("@/lib/db"))["prisma"];

/** Same result as the former upsert (reuse by unique code), but says whether THIS call created the row. */
async function findOrCreate(find: () => Promise<{ id: string } | null>, create: () => Promise<{ id: string }>): Promise<{ id: string; created: boolean }> {
  const found = await find();
  if (found) return { id: found.id, created: false };
  try {
    return { id: (await create()).id, created: true };
  } catch (e) {
    const again = await find(); // a concurrent create won the unique code: reuse it, as the upsert did
    if (again) return { id: again.id, created: false };
    throw e;
  }
}

export async function linkTeachingEmployee(
  prisma: Prisma,
  tag: string,
  userId: string,
  opts: { staffType?: "TEACHING" | "NON_TEACHING"; status?: "ACTIVE" | "RESIGNED"; ledger?: RunLedger } = {},
): Promise<string> {
  const code = `FX${tag}`.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 18);
  const staffType = opts.staffType ?? "TEACHING";
  // With a ledger (converted suites), a department / designation is recorded only when THIS call created it: one that
  // already existed is reused and never becomes this run's to delete.
  const department = await findOrCreate(
    () => prisma.department.findUnique({ where: { code }, select: { id: true } }),
    () => prisma.department.create({ data: { code, name: `Fixture ${code}`, nameKey: `fixture ${code.toLowerCase()}` }, select: { id: true } }),
  );
  if (department.created) opts.ledger?.record("department", department.id);
  const desigCode = `${code}-${staffType === "TEACHING" ? "T" : "N"}`;
  const designation = await findOrCreate(
    () => prisma.designation.findUnique({ where: { code: desigCode }, select: { id: true } }),
    () => prisma.designation.create({ data: { code: desigCode, name: `Fixture ${desigCode}`, nameKey: `fixture ${desigCode.toLowerCase()}`, staffType }, select: { id: true } }),
  );
  if (designation.created) opts.ledger?.record("designation", designation.id);
  const leaving = opts.status === "RESIGNED";
  const employee = await prisma.employee.create({
    data: {
      employeeCode: `FIX-${code}-${userId.slice(-8)}`,
      staffType,
      appointmentType: "PERMANENT",
      employmentStatus: opts.status ?? "ACTIVE",
      firstName: "Fixture",
      fullName: "Fixture Teacher",
      fullNameNormalized: "fixture teacher",
      dob: new Date("1985-01-01T00:00:00.000Z"),
      gender: "OTHER",
      personalPhone: "9000000000",
      departmentId: department.id,
      designationId: designation.id,
      joiningDate: new Date("2020-06-01T00:00:00.000Z"),
      leavingDate: leaving ? new Date("2026-01-01T00:00:00.000Z") : null,
      leavingReason: leaving ? "Fixture" : null,
    },
    select: { id: true },
  });
  opts.ledger?.record("employee", employee.id);
  await prisma.user.update({ where: { id: userId }, data: { employeeId: employee.id } });
  return employee.id;
}

/**
 * Exact-id cleanup of the fixtures `linkTeachingEmployee` recorded in the ledger: unlink this run's users from this
 * run's employees, then the employees, designations and departments the run created. Place these steps BEFORE the
 * user steps (user.employee_id → employee is RESTRICT).
 */
export async function staffFixtureSteps(db: SqlRunner, ledger: RunLedger): Promise<CleanupStep[]> {
  const employees = ledger.ids("employee");
  const linkedUsers = employees.length ? ledger.ids("user") : [];
  const linked = linkedUsers.length
    ? (await db.rows<{ id: string }>(Prisma.sql`SELECT "id" FROM "user" WHERE "id" = ANY(${linkedUsers}::text[]) AND "employee_id" = ANY(${employees}::text[])`)).map((r) => r.id)
    : [];
  return [
    await clearColumnStep(db, ledger, "user", "employee_id", linked, [{ column: "employee_id", in: employees }]),
    await idStep(db, ledger, "employee", employees),
    await idStep(db, ledger, "designation", ledger.ids("designation")),
    await idStep(db, ledger, "department", ledger.ids("department")),
  ];
}

