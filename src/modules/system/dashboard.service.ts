import { hasPermission, scopeFor, type AuthContext } from "@/lib/rbac/authorize";
import { countApplicationsByStatus } from "@/modules/admissions/admissions.service";
import { listEnquiries } from "@/modules/enquiries/enquiries.service";
import { canBrowseEmployees } from "@/modules/hr/hr.policy";
import { countCurrentStaff } from "@/modules/hr/hr-dashboard.service";
import { getSchoolProfilePublic } from "@/modules/settings/settings.public";
import { canBrowseStudents, countStudentsByStatus, studentFilterOptions } from "@/modules/students/students.service";

/** What a new installation is seeded with (prisma/seed-core.ts): still there means the school's details aren't filled in. */
const PLACEHOLDER_NAMES = ["Demo Public School", "School"];

export interface DashboardSummary {
  /** null = the user may not see that number. */
  students: { active: number; ownSectionsOnly: boolean } | null;
  staff: number | null;
  applications: { waiting: number; drafts: number } | null;
  newEnquiries: number | null;
  /** First steps of a new school, for the people who can do them; null once finished or for everyone else. */
  setup: { schoolDetails: boolean; session: boolean; classes: boolean; staff: boolean; students: boolean } | null;
}

const atAll = (ctx: AuthContext, key: "admission.read" | "enquiry.read") => hasPermission(ctx, key) && scopeFor(ctx, key) === "ALL";

/**
 * Numbers for the ERP home page. Each one comes from the owning module's service (which authorizes again) and is asked for
 * only when the user holds the permission behind it, so the page never widens access.
 */
export async function getDashboardSummary(ctx: AuthContext): Promise<DashboardSummary> {
  const seesStudents = canBrowseStudents(ctx);
  const [students, staff, applications, enquiries] = await Promise.all([
    seesStudents ? countStudentsByStatus(ctx) : null,
    canBrowseEmployees(ctx) ? countCurrentStaff(ctx) : null,
    atAll(ctx, "admission.read") ? countApplicationsByStatus(ctx) : null,
    atAll(ctx, "enquiry.read") ? listEnquiries(ctx, { status: "NEW" }) : null,
  ]);

  let setup: DashboardSummary["setup"] = null;
  const runsSchool = hasPermission(ctx, "settings.manage") && hasPermission(ctx, "academic.manage");
  if (runsSchool && students && staff !== null && scopeFor(ctx, "student.read") === "ALL") {
    const everStudents = Object.values(students).some((n) => n > 0);
    if (!everStudents || staff === 0) {
      const [profile, options] = await Promise.all([getSchoolProfilePublic(), studentFilterOptions(ctx)]);
      setup = { schoolDetails: !PLACEHOLDER_NAMES.includes(profile.name), session: options.sessions.length > 0, classes: options.classes.length > 0, staff: staff > 0, students: everStudents };
    }
  }

  return {
    students: students && { active: students.ACTIVE, ownSectionsOnly: scopeFor(ctx, "student.read") === "ASSIGNED" },
    staff,
    applications: applications && { waiting: applications.SUBMITTED + applications.UNDER_REVIEW, drafts: applications.DRAFT },
    newEnquiries: enquiries && enquiries.byStatus.NEW,
    setup,
  };
}
