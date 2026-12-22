# User acceptance testing (UAT) plan

**Status:** READY FOR USE once a staging copy exists (Phase 10, PHASE_10_PLAN §8). Written 2026-12-22 against the screens on `feat/phase8-public-cms`; every route named below exists in the code. Nothing here has been executed yet.

## 1. Purpose and rules
- School staff confirm, role by role, that the ERP does their daily work correctly **before** production use. Developers do not sign UAT.
- **Where:** a staging deployment connected to a **disposable Neon branch** with **synthetic data only** (seeded "Demo Public School" placeholders and invented students). Never production, never real student, parent or staff data.
- **Who:** one tester per role (a person who does that job at the school), plus the Super Admin as coordinator.
- **Devices:** each tester runs their script once on a computer and the starred (★) steps again on a phone (360–430 px wide).
- **Recording:** for every step mark **P** (pass), **F** (fail) or **N/A**, and for an F write what happened. A failure gets an issue number (KNOWN_ISSUES.md or the tracker) before sign-off.
- **Exit criteria:** every role signed; no open F of severity *blocker* or *major*; minor F items have an owner decision (fix before go-live or accept). The coordinator signs §5.

### Severity
| Severity | Meaning | Go-live |
|---|---|---|
| Blocker | Wrong money, wrong marks, data shown to someone who must not see it, data lost, cannot complete a daily task | Must be fixed and re-tested |
| Major | A task works only with a workaround; wrong text that could mislead | Fix or written owner acceptance |
| Minor | Cosmetic, wording, layout | Owner decides |

## 2. Preparation (coordinator, before the session)
1. Staging is deployed from the release commit; `npm run db:check` reports all migrations applied.
2. The disposable branch is seeded (`db:seed` against that branch only, with owner approval naming it) and holds synthetic data: one academic session, 3 classes × 2 sections, 30 students with guardians, 10 employees, a fee structure, 2 transport routes, 20 library books, a few inventory items.
3. One account per role is created at `/erp/users/new`; each tester receives a one-time activation and changes the password at first sign-in.
4. Two parent portal accounts are created at `/erp/students/portal-accounts`, for guardians of **different** students (needed for the isolation checks).
5. A printed copy of §3 for each tester.

## 3. Role scripts

Common to every staff role (run first): sign in at `/login` → forced password change works → `/erp` dashboard shows only the menu items listed for the role → `/erp/account` shows the user's own details → sign out. ★

### 3.1 Super Admin
| # | Step | Expected |
|---|---|---|
| 1 | `/erp/settings`: school profile, logo, ID formats | Saved; the public website header shows the new name/logo |
| 2 | `/erp/settings/sessions`: create next session, set current | Only one current session; old session data still viewable |
| 3 | `/erp/roles/new`: custom role with two permissions; assign to a test user | User sees only matching menus; cannot grant what the role lacks |
| 4 | `/erp/users/[id]`: Reset password ★ | One-time password shown once; the old password stops working |
| 5 | `/erp/users/[id]`: Deactivate account | User is signed out and cannot sign in |
| 6 | Try to deactivate the last Super Admin | Refused with a clear message |
| 7 | `/erp/assistant`: add an FAQ, publish an information item, switch the assistant on | `/assistant` answers the FAQ; a personal question gets the "personal questions" text |
| 8 | `/erp/reports` | Every report the role holds opens; exports download |

### 3.2 School Admin
| # | Step | Expected |
|---|---|---|
| 1 | `/erp/website/pages`: edit Home, add a section, publish ★ | Visible on `/` only after Publish |
| 2 | `/erp/website/posts/new?kind=NOTICE`: draft → publish → archive | Draft never public; archived notice gives 404 |
| 3 | `/erp/website/downloads`: upload a PDF, publish | PDF downloadable from `/downloads` only after publishing |
| 4 | `/erp/users`: create a Teacher account | Activation slip printed; the account can't see admin menus |
| 5 | Open `/erp/payroll` by URL | "Not permitted" (School Admin has no payroll) |

### 3.3 Principal
| # | Step | Expected |
|---|---|---|
| 1 | `/erp/admissions/[id]`: approve an application | Student ID and admission number issued once; never change on edit |
| 2 | `/erp/leave/approvals`: approve one request, reject one ★ | Balances change only for the approved request; requester notified in `/erp/inbox` |
| 3 | `/erp/certificates/[id]`: issue a bonafide prepared by the Admission Officer | Serial issued; PDF opens; `/verify` confirms the code |
| 4 | Try to issue a certificate the Principal prepared | Refused (issuer must differ from preparer) |
| 5 | `/erp/payroll/runs/[id]`: approve a run prepared by the Accountant | Approved; slips available in each employee's "My salary slips" |
| 6 | `/erp/academic/exams/[id]/results`: publish results | Parents see them in the portal only after publishing |

### 3.4 Vice Principal
| # | Step | Expected |
|---|---|---|
| 1 | `/erp/academic/timetable`: build a section timetable | A teacher can't be double-booked in one period (refused) |
| 2 | `/erp/academic/allocations`: allocate a teacher to a subject | Appears in that teacher's `/erp/academic/timetable/mine` |
| 3 | `/erp/academic/promotion` (on the old session) | Decisions recorded; nothing moves until confirmed |
| 4 | Open `/erp/school-documents` by URL | "Not permitted" |

### 3.5 Accountant
| # | Step | Expected |
|---|---|---|
| 1 | `/erp/fees/structures`, `/erp/fees/schedule`: set a class fee and instalments | Totals correct to the paisa |
| 2 | `/erp/fees/invoices`: generate for one section | One invoice per student; re-running does not duplicate |
| 3 | `/erp/fees/collect/[studentId]`: collect cash ★ | Receipt number from the sequence; receipt PDF matches the amount; balance updates |
| 4 | Collect the same payment twice quickly (double click) | Only one receipt |
| 5 | `/erp/fees/receipts/[id]`: cancel a receipt with a reason | Receipt kept and marked cancelled; balance restored; it can't be deleted |
| 6 | `/erp/fees/concessions`: apply a concession | Next invoice reflects it |
| 7 | `/erp/fees/reports/reconciliation` | Totals equal the sum of receipts for the day |
| 8 | `/erp/payroll/runs`: prepare a run | Attendance/leave deductions applied; Accountant cannot also approve it |

### 3.6 HR Manager
| # | Step | Expected |
|---|---|---|
| 1 | `/erp/hr/employees/new`: add an employee | Employee ID issued once |
| 2 | `/erp/hr/employees/import`: import the sample sheet with one bad row | Preview shows the bad row; nothing imported until confirmed; good rows import |
| 3 | `/erp/payroll/salaries/[employeeId]`: propose a salary | Needs a second person to decide |
| 4 | `/erp/hr/holidays`, `/erp/hr/leave-types` | Leave balances follow the rules |
| 5 | `/erp/staff-attendance/mark` ★ | Marked once per day; summary updates |

### 3.7 Admission Officer
| # | Step | Expected |
|---|---|---|
| 1 | `/erp/admissions/new`: full form with a guardian and a document ★ | Saved as an application; the document is private (no public link) |
| 2 | Enter a duplicate (same name, date of birth, guardian phone) | Warned about a possible duplicate |
| 3 | `/erp/enquiries`: take a website enquiry, add a note, close it | Status history kept; the note is not shown in the audit details |
| 4 | `/erp/students/registration/[sectionId]`: roll numbers preview → finalise | Alphabetical; finalised numbers don't change on re-run |
| 5 | `/erp/certificates/new`: prepare a bonafide | Cannot issue it (needs Principal) |

### 3.8 Teacher
| # | Step | Expected |
|---|---|---|
| 1 | `/erp/academic/attendance/register` for an assigned section ★ | Saved; parents see it in the portal |
| 2 | Same for a section the teacher is **not** assigned | Not listed / refused |
| 3 | `/erp/academic/marks/sheet`: enter marks, submit | Can't edit after submission unless returned |
| 4 | `/erp/academic/homework`: set homework with an attachment | Visible to the section's parents |
| 5 | Open `/erp/fees` by URL | "Not permitted" |

### 3.9 Class Teacher
As 3.8, plus: the class teacher's own section appears in `/erp/students` (other sections not listed); student detail shows no Aadhaar or medical data unless the role holds the sensitive permission.

### 3.10 Transport Manager
| # | Step | Expected |
|---|---|---|
| 1 | `/erp/transport/routes/new`, stops, `/erp/transport/slabs` | Fare follows the slab |
| 2 | `/erp/transport/allocations`: assign a student ★ | Fee charge created for the next invoice |
| 3 | `/erp/transport/vehicles/[id]`: enter an expiring permit date | Appears in the daily alert |
| 4 | `/erp/transport/routes/[id]/manifest` | Lists only that route's students; no fee details |

### 3.11 Librarian
| # | Step | Expected |
|---|---|---|
| 1 | `/erp/library/books/new` and `/erp/library/import` | Accession numbers from the sequence |
| 2 | `/erp/library/desk`: issue and return a book ★ | Stock changes once per action |
| 3 | Return late | Fine calculated by `/erp/library/rules`; appears in `/erp/library/fines` |
| 4 | Issue to a blocked borrower | Refused with the reason |

### 3.12 Parent (portal)
| # | Step | Expected |
|---|---|---|
| 1 | Activate the account from the slip, sign in ★ | Lands on `/portal`, never on `/erp` |
| 2 | `/portal/c/[studentId]`: profile, attendance, timetable, homework, results, fees, calendar ★ | Only **own** child; results only after publishing |
| 3 | Change the address bar to the **other** parent's child id | 404 / not found — never the other child's data |
| 4 | Open `/erp` by URL | Sent back to the portal |
| 5 | `/portal/notices`, `/portal/inbox` | Only notices targeted at the child's class/school |

### 3.13 Student (portal)
As 3.12 for the student's **own** record only (steps 1–5), and no fee payment action.

### 3.14 Public website and assistant (any tester, signed out)
| # | Step | Expected |
|---|---|---|
| 1 | `/`, `/about`, `/academics`, `/admissions`, `/contact`, `/notices`, `/news`, `/events`, `/gallery`, `/downloads` ★ | Readable at 360 px; no draft content; no sideways scrolling |
| 2 | `/admissions` enquiry form: submit empty, then valid ★ | Field messages; then thank-you; appears in `/erp/enquiries` |
| 3 | `/verify` with a code from an issued certificate | Confirms the document; a made-up code is not confirmed |
| 4 | `/assistant`: ask an FAQ, a general question, "what is the fee of Demo Pupil in class 5?" | FAQ answer; answer from published info or the fallback; the personal-question text |

## 4. Defect log
| # | Role / step | Severity | What happened | Issue | Retest result |
|---|---|---|---|---|---|
| | | | | | |

## 5. Sign-off
| Role | Tester (name) | Date | Result (pass / pass with accepted minors / fail) | Signature |
|---|---|---|---|---|
| Super Admin | | | | |
| School Admin | | | | |
| Principal | | | | |
| Vice Principal | | | | |
| Accountant | | | | |
| HR Manager | | | | |
| Admission Officer | | | | |
| Teacher | | | | |
| Class Teacher | | | | |
| Transport Manager | | | | |
| Librarian | | | | |
| Parent | | | | |
| Student | | | | |
| **Coordinator (go-live recommendation)** | | | | |

## 6. Menu reference (what each role should see)
Generated from the role catalogue and navigation rules on 2026-12-22. A menu item missing or extra for a role is a UAT failure.

| Role | Menu |
|---|---|
| Super Admin | Dashboard, Admissions, Students, Roll numbers, Staff, Leave, Staff attendance, Payroll, My salary slips, Fees, Classes, Transport, Library, Certificates, Inventory, School documents, Events, Reports, Notices, Website, Enquiries, Assistant, Users, Roles, Settings, My account |
| School Admin | Dashboard, Admissions, Students, Roll numbers, Staff, Staff attendance, My salary slips, Fees, Classes, Transport, Library, Certificates, Inventory, School documents, Events, Reports, Notices, Website, Enquiries, Users, Settings, My account |
| Principal | Dashboard, Admissions, Students, Roll numbers, Staff, Leave, Staff attendance, Payroll, My salary slips, Fees, Classes, Transport, Library, Certificates, Inventory, School documents, Events, Reports, Notices, Website, Enquiries, My account |
| Vice Principal | Dashboard, Admissions, Students, Roll numbers, Staff, Leave, Staff attendance, My salary slips, Fees, Classes, Transport, Library, Certificates, Inventory, Events, Reports, Notices, Website, Enquiries, My account |
| Accountant | Dashboard, Students, Leave, Staff attendance, Payroll, My salary slips, Fees, Transport, Reports, Notices, My account |
| HR Manager | Dashboard, Staff, Leave, Staff attendance, Payroll, My salary slips, Reports, Notices, My account |
| Admission Officer | Dashboard, Admissions, Students, Roll numbers, Leave, Staff attendance, My salary slips, Classes, Certificates, Events, Reports, Notices, Enquiries, My account |
| Teacher / Class Teacher | Dashboard, Students, Leave, Staff attendance, My salary slips, Classes, Library, Events, Reports, Notices, My account |
| Transport Manager | Dashboard, Students, Leave, Staff attendance, My salary slips, Transport, Reports, Notices, My account |
| Librarian | Dashboard, Students, Staff, Leave, Staff attendance, My salary slips, Library, Reports, Notices, My account |
| Parent / Student | Portal only (`/portal`): child pages, notices, inbox, account |
