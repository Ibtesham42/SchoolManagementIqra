# Authentication and RBAC

## 1. Authentication

| Aspect | Design |
|---|---|
| Credentials | Username/email + password. Parents/students may log in with a username issued by the school (many parents share emails). |
| Hashing | Argon2id (`@node-rs/argon2`), memoryCost 19 MiB, timeCost 2, parallelism 1 (OWASP baseline). Rehash on login if params change. |
| Session | 32-byte random token in cookie `__Host-sid` over HTTPS (`sid` on plain-HTTP localhost) — `HttpOnly; Secure; SameSite=Lax; Path=/`. DB stores **SHA-256 of token** only. |
| Lifetime | Idle 8 h for staff, 30 days for "keep me signed in" on **portal-only accounts** (role set exactly {PARENT} or {STUDENT}, ADR-045 — a staff account gets 8 h even with the tick, and so does any mixed set); **absolute 30 days from sign-in**. Sliding renewal when < half the idle lifetime remains (`nextSessionExpiry`, unit tested); renewal never grows the idle lifetime. `lastSeenAt` marks the start of the current idle window, not the last request. |
| Revocation | Deactivation, password change, password reset (self-service or by admin) delete the user's sessions. Role/permission changes need no revocation: permissions are loaded on every request, so they apply on the next page load. "Sign out other devices" (My account) and "Sign out of all devices" (Users → user) are available. |
| Lockout | 5 failed attempts / 15 min per account → temporary lock (15 min), audit entry. Rate limits (S-03, 2026-11-10): per IP 20 attempts / 15 min; per **(username, IP)** 10 attempts / 15 min; per username **failed** attempts 30 / 15 min (checked before any work; successful logins don't count) — so nobody can keep a user out from another address by spending a shared bucket. Admin unlock, admin password reset and a completed reset clear the account lock **and** the user's limiter buckets. Password change has its own per-user bucket. Generic error message ("Invalid credentials"). Residual by design: 5 wrong passwords still lock the account for 15 min (admin unlock ends it). |
| Password policy | ≥ 10 chars, checked against a common-password list; no forced rotation. First-login forced change for admin-issued passwords. |
| Reset | `/forgot-password`: identical response whether or not the account exists; rate limited per IP and per identifier (5/hour). Single-use token (SHA-256 in DB, 30 min, only the newest link works) delivered in the URL **fragment** (`/reset-password#token=…`) so it never reaches server/proxy logs; the page strips it from history and POSTs it. Lookup and email run after the response (`after()`) so timing doesn't reveal account existence. Page served with `Referrer-Policy: no-referrer`. Completing a reset ends all sessions. Users without email: admin "Reset password" issues a one-time temporary password (shown once, never stored in plain text) and forces a change. |
| Portal activation (Phase 6A-M3, ADR-046) | Parent accounts are created by the office with **no usable password** (login and email reset treat them like a wrong password / no account). The printed slip carries the username (the mobile number by default) and a one-time code: 12 capitals/digits without look-alikes (~59 bits), SHA-256 stored, valid 21 days, only the newest works, void after 5 wrong dates of birth entered with the right code (a wrong code counts nowhere — knowing a parent's mobile number must not let anyone void their slip). `/activate`: username + code + the date of birth of a child the account can see + privacy consent (version stored on the user) + new password; one message for every mismatch; limits 10 / h per IP (first), then — after the password checks — 10 / h per (username, IP) and 30 FAILURES / h per username (the login model, so knowing a mobile number can't keep the parent out from another address) before any lookup; unknown usernames run equivalent reads; Argon2 before the transaction; user → code rows locked; a fresh session afterwards, every older session / code / reset link ends. Office "print a new slip" = reset (old password stops working, signed out everywhere). Deactivation ends sessions and voids codes. A portal account without recorded consent gets no login and no session; `/erp/users` refuses to edit, reset or (de)activate portal accounts, and the email reset never serves them (Family access only). Slips go to the parent in person or in a sealed envelope: the date-of-birth check is weak against the child carrying the slip (accepted risk R3; impact limited to the child's own data). |
| CSRF | Server actions: Next.js Origin check. Route handlers with cookies: verify `Origin`/`Host` match on non-GET. Webhooks: no cookie, signature-verified. |
| 2FA | Planned (TOTP) for Super Admin, Accountant, HR — see ROADMAP. |

## 2. Authorization model

```
User ─< UserRole >─ Role ─< RolePermission >─ Permission(key)
                         └─ scope per permission: ALL | ASSIGNED | SELF | CHILDREN
```

- `authorize(ctx, key)` — does any of the user's roles grant `key`? Returns the **widest scope** granted.
- Policies narrow by scope:
  - `ASSIGNED` — teacher's allocated class/sections/subjects for the current session (class teacher: their section).
  - `SELF` — the user's own Employee/Student record.
  - `CHILDREN` — students linked via `StudentGuardian` to the parent user.
- Super Admin role is flagged `isSystem` and bypasses checks; it cannot be deleted or have permissions removed, and the last active Super Admin cannot be deactivated.
- Roles other than Super Admin are editable in **Settings → Roles & Permissions**. Every change is audited.

## 2a. Administration rules (implemented — `src/modules/identity/identity.policy.ts`)

| Rule | Enforced by |
|---|---|
| The `SUPER_ADMIN` role is a system role: permissions, key and name immutable; cannot be deleted. | `assertCanEditRole`, `assertCanDeleteRole` |
| Only a Super Admin may assign or remove the Super Admin role, or modify/deactivate/reset a Super Admin account. | `assertCanModifyUser`, `assertCanAssignRoles` |
| A Super Admin cannot remove the role from their own account; nobody can deactivate themselves. | `assertCanAssignRoles`, `assertCanDeactivate` |
| At least one active Super Admin always remains, under concurrent changes too: every transaction that can change Super Admin membership first takes a transaction-scoped advisory lock (row locks on a join are insufficient under READ COMMITTED). | `assertKeepsASuperAdmin` + `lockSuperAdminGuard` |
| **Anti-escalation:** a non–Super Admin holding `user.manage`/`role.manage` can only assign roles, or grant/revoke permissions, that they hold themselves at a covering scope, and cannot edit a role they hold. | `actorCovers`, `assertGrantsWithinActor`, `assertCanEditRole` |
| **No account takeover:** a non–Super Admin may only modify (edit, reset password, unlock, deactivate, sign out) users whose **entire** permission set they hold. Consequence: to delegate account administration for, say, teachers, the delegate must also hold the Teacher role's permissions; otherwise keep it with the Super Admin. | `assertCanModifyUser` |
| Scope coverage is a partial order: `ALL` covers everything; a scope covers itself; any scope covers `SELF`; `ASSIGNED` and `CHILDREN` don't cover each other. | `scopeCovers` |
| A pending forced password change blocks every permissioned operation (even for Super Admin). | `authorize`, `hasPermission` |
| Every change is audited in the same transaction (before/after, secrets redacted). | `lib/audit` |

The UI disables options the policy would reject (same functions), but the server re-checks everything.

## 3. Permission catalog (`module.action`)

| Module | Permissions |
|---|---|
| Users/Roles | `user.read` `user.manage` `role.manage` |
| Settings | `settings.read` `settings.manage` `session.manage` `template.manage` |
| CMS | `cms.read` `cms.edit` `cms.publish` `enquiry.read` `enquiry.manage` |
| Admissions | `admission.read` `admission.create` `admission.approve` |
| Students | `student.read` `student.create` `student.update` `student.delete` `student.sensitive.read` (Aadhaar, medical) `student.document.read` `student.document.manage` (upload/replace/verify/remove student & admission documents — Phase 2B) `student.promote` `student.transfer` `discipline.manage` |
| Roll numbers | `rollnumber.generate` `rollnumber.finalize` `rollnumber.correct` |
| ID cards/Docs | `idcard.generate` `document.generate` `certificate.issue` |
| HR | `employee.read` (directory; **SELF** = own linked record, Phase 3A M3b) `employee.personal.read` (personal details & documents — Phase 3A, H6) `employee.manage` `employee.document.manage` (Phase 3A, H8) `employee.sensitive.read` (PAN/bank — reserved for payroll 3C) `leave.request` `leave.approve` |
| Attendance | `attendance.student.mark` `attendance.student.read` `attendance.employee.mark` `attendance.employee.read` |
| Payroll | `payroll.read` `payroll.prepare` `payroll.approve` `payroll.pay` `salary.structure.manage` `salary.self.read` |
| Fees | `fee.structure.manage` `fee.read` `fee.collect` `fee.concession.manage` `fee.concession.approve` `fee.refund` `fee.report` `fee.pay.online` |
| Transport | `transport.read` `transport.manage` `transport.assign` |
| Academics | `academic.read` (view classes & sections; ASSIGNED = own class-teacher sections, ADR-034) `academic.manage` `timetable.manage` `exam.manage` `marks.enter` `marks.approve` `result.publish` `reportcard.generate` |
| Library | `library.read` `library.manage` `library.issue` |
| Inventory | `inventory.read` `inventory.manage` |
| Import/Export | `import.run` `export.run` (each export additionally needs the module's read permission; sensitive columns need `*.sensitive.read`). **Exception (ADR-039):** the per-sheet marks import and its template need only the right to save that marks sheet now |
| Chatbot | `chatbot.manage` `chatbot.analytics` |
| System | `audit.read` `backup.manage` `integration.manage` `notification.send` |

## 4. Default role matrix (seeded; Super Admin can edit)

Scope shown in brackets; no bracket = ALL.

| Role | Key grants |
|---|---|
| Super Admin | everything (system role) |
| School Admin | user.read, settings.read, **settings.manage, session.manage** (school profile, logo, regional settings, academic sessions — owner decision 2026-11-09), cms.*, admission.* (incl. **admission.approve**), student.* (no sensitive; incl. **student.document.manage**), rollnumber.generate, idcard.generate, document.generate, employee.read, **employee.manage, employee.personal.read, employee.document.manage** (Phase 3A — Q1/H6/H8, 2026-11-10), attendance.*.read, fee.read, transport.read, academic.read, academic.manage, library.read, inventory.read, export.run, import.run — **trimmed by Super Admin as needed** |
| Principal | read on all academic/student/employee modules (incl. academic.read), **admission.approve** (approver with School Admin — D2, 2026-11-10), student.sensitive.read, **employee.personal.read** (Phase 3A, H6), leave.approve, marks.approve, result.publish, rollnumber.finalize, certificate.issue, payroll.approve, fee.report, cms.publish, audit.read |
| Vice Principal | Principal minus payroll.approve, audit.read |
| Accountant | fee.*, payroll.read, payroll.prepare, payroll.pay, transport.read, export.run (fee/payroll) |
| HR Manager | employee.*, leave.approve, attendance.employee.*, salary.structure.manage, payroll.prepare, payroll.read |
| Admission Officer | admission.read, admission.create (**prepares and submits — never approves**, D2), student.read/create/update, student.document.read, **student.document.manage**, enquiry.*, rollnumber.generate, idcard.generate, document.generate, academic.read (class/section list for admissions) |
| Teacher | student.read [ASSIGNED], attendance.student.mark [ASSIGNED], marks.enter [ASSIGNED], timetable read, leave.request, salary.self.read [SELF], library.read, academic.read [ASSIGNED], attendance.employee.read [SELF] (own attendance, L9; also Accountant, Admission Officer, Transport Manager, Librarian) |
| Class Teacher | Teacher + attendance.student.mark/read for own section, discipline.manage [ASSIGNED], student.update (contact fields) [ASSIGNED] |
| Transport Manager | transport.*, student.read (name/class/stop only) [ASSIGNED via route] |
| Librarian | library.*, student.read (basic), employee.read (directory fields only — Q3), employee.personal.read **SELF** (own record — H7) |
| Parent | student.read [CHILDREN], attendance.student.read [CHILDREN], fee.read [CHILDREN], results [CHILDREN], online fee payment [CHILDREN], notices |
| Student | own profile/attendance/results/timetable/library history [SELF] |

> **System-level authority stays with Super Admin**: `user.manage`, `role.manage`, `backup.manage`, `chatbot.manage` and `audit.read` (Principal too) are not granted to School Admin, and `settings.manage` covers only school-level data (profile, logo, regional, timings). Integration toggles, provider settings and usage caps (`SchoolSetting.features`) must get their own Super Admin–only permission when a screen for them is built — never `settings.manage`. **One school per installation** (ADR-002, confirmed by ADR-030): each school has its own deployment, database, storage and keys, so there is no tenant boundary inside the app. Super Admin is the top authority *of that installation*.
>
> **Classes & sections** (Phase 2, ADR-034): `academic.manage` (Super Admin, School Admin) is the only write permission. Assigning a class teacher widens that teacher's ASSIGNED scope to the section — not an escalation (the permissions come from the teacher's own role; the assigning admin holds them at ALL) and audited. Eligible class teachers: active users holding the TEACHER or CLASS_TEACHER system role. Re-seeding an existing database gives a permission that is new in that run its catalog default grants on existing roles too (`newPermissionGrants`, seed core); existing grants are never changed.
>
> **Admissions (Phase 2B, D2)**: approvers are School Admin and Principal (`admission.approve`); the Admission Officer prepares and submits (`admission.create`) and manages documents (`student.document.manage`) but never approves — maker-checker. Teachers, Accountant, Parent and Student hold no admission or document permission (Accountant keeps its existing `student.read`, D8). Seed note: `student.document.manage` is new, so a re-seed adds it to School Admin and Admission Officer on an existing database; Principal's `admission.approve` is an existing permission and is **not** added by the seed (existing grants are never changed) — a Super Admin grants it in Roles (audited) or through a separately approved step.
>
> **Documents**: `document.generate` (issue) and `document.revoke` (invalidate; Super Admin and Principal by default) are separate — holding one never implies the other.

Note: a user may hold several roles (e.g. Teacher + Class Teacher); grants union, widest scope wins.

## 5. Enforcement checklist (every endpoint)

1. Session required (except public routes & webhooks).
2. `authorize` with the exact permission.
3. Policy check against the specific record IDs in the request (prevents IDOR).
4. Response shaped by a field-level serializer that drops sensitive fields lacking `*.sensitive.read`.
5. Integration test proving a forbidden role gets 403 (see TESTING_STRATEGY.md).

## Scopes the role editor offers (S-08, 2026-11-10)

**Staff attendance (Phase 3B M4/M5):** marking needs `attendance.employee.mark` (HR Manager, Super Admin) and never covers the marker's own record; the monthly register and any employee's month need `attendance.employee.read` at ALL; staff roles see only their own month (SELF, L9). The **payroll summary** (counts only — no reasons, leave types or personal data) is open to ALL attendance readers **and to `payroll.prepare` holders** (Accountant, HR Manager) — decision M5-1, PHASE_3B_PLAN.md; it does not extend to the day-by-day view. Its CSV export additionally needs `export.run`.

**Own salary slips (Phase 3C decision Q, 2026-11-19):** `salary.self.read` (SELF only) is also granted to School Admin, Principal and Vice Principal, so every staff role can see its own slips (catalog 84 / 13 / 300).

**Exams and report cards (Phase 4 decisions AC11, AC12, 2026-11-19):** `exam.manage` and `reportcard.generate` for School Admin and Principal; `reportcard.generate` at ASSIGNED (own section) for Class Teacher. Catalog 84 / 13 / 305 at the time (85 / 13 / 309 after 4C added `homework.manage`). ASSIGNED for `reportcard.generate` is honoured by the 4B report-card service (own class-teacher section).

`ALLOWED_SCOPES` in `src/lib/rbac/catalog.ts`: every permission can be granted for **all records**; a narrower scope only where the catalog's default roles use it (the owning module implements it or, for portal scopes not built yet, refuses it) — today `student.read`, `student.update`, `academic.read`, `discipline.manage`, `attendance.student.*`, `attendance.employee.read` (SELF = own linked staff record, 3B-M4), `marks.enter`, `result.read`, `fee.read`, `fee.pay.online`, `timetable.read`, `library.read`; `salary.self.read` is **SELF only**. The editor shows only these; `setRolePermissions` refuses a new or changed grant outside them (an unchanged older grant is left alone). A module that starts honouring a new scope must be added there with its policy and tests. Class-teacher (ASSIGNED) access ends when the section's session is CLOSED (S-02) and when the user loses the TEACHER / CLASS_TEACHER role (S-09).



### Staff self-access ("My profile", Phase 3A M3b — owner decision H7, 2026-11-18)
- `AuthContext.employeeId` = `User.employeeId` (loaded with every request); SELF on `employee.read` / `employee.personal.read` means exactly that record. No link → no SELF access (fail closed).
- Grants: Accountant, Admission Officer, Teacher, Class Teacher, Transport Manager hold both at SELF; Vice Principal and Librarian keep `employee.read` ALL and hold `employee.personal.read` SELF. Parent and Student hold no staff permission. Lists and searches always need ALL.
- Linking an account (H2) therefore carries access: only holders of `employee.manage` + `user.manage` + `employee.read`/`employee.personal.read` at ALL may link, and non–Super Admins can't link their own account (KI-065).
- Class teachers (H4): new assignments need the user's account linked to an ACTIVE, TEACHING employee; existing assignments are unaffected.
- Delegated administration with the SELF grants (review M3b, Info): `assertCanModifyUser` requires the actor to cover every permission of the target. A custom role with `user.manage` but without `employee.read` / `employee.personal.read` therefore can no longer modify or assign Teacher, Class Teacher, Accountant, Admission Officer, Transport Manager, Vice Principal or Librarian accounts (they now hold those permissions at SELF). Correct anti-escalation; no default role is affected (only Super Admin holds `user.manage`).
- Re-saving an existing class-teacher assignment whose teacher no longer meets H4 now returns a validation message instead of doing nothing (the H4 check runs first, under the employee lock).

### Portal (Phase 6, decisions P1–P24; owner 2026-11-22)
- **Catalog 89 / 13 / 320** (from 86 / 13 / 312): new `homework.read` (Parent CHILDREN, Student SELF), `notice.manage` (School Admin, Principal, Class Teacher ASSIGNED), `portal.account.manage` (School Admin); Student loses `fee.read` SELF (P16); Parent / Student `notice.read` narrowed from ALL to CHILDREN / SELF (no portal role holds an ALL grant). Super Admin gets the new permissions automatically. **Synced to development and Test 2026-11-22** (owner-approved; dry run, one guarded transaction each, 312 → 320, all 13 roles exact).
- Portal reads go through `lib/rbac/portal-scope.portalCanSee` (ADR-044). Portal accounts are exclusive (ADR-045).
- Anti-escalation: assigning the Parent role through the generic user editor now also needs `homework.read`; portal accounts are provisioned through `portal.account.manage` (6A-M3), never `/erp/users`.

### Phase 7 (O20, O27, O28, O33–O35; owner 2026-11-26)
- **Catalog 94 / 13 / 335** (from 89 / 13 / 320), changed in code with 7A-M1 for the whole of Phase 7 (PHASE_7_PLAN.md §4): new `certificate.prepare` (School Admin, Admission Officer), `inventory.approve` (Principal), `schooldoc.read` (School Admin, Principal), `schooldoc.manage` (School Admin), `event.manage` (School Admin, Principal); School Admin also gets `inventory.manage`, Transport Manager gets `export.run` (O33). Super Admin gets the new permissions automatically. **Synced to development and Test 2026-12-06** (owner-approved): dry run first on each, then one guarded transaction (Super Admin guard lock first, live identity re-checked inside, only the approved 5 permissions + 15 grants — any other difference aborts), every catalog role verified exactly, one audit row per changed role (`role.catalog_sync`); 89 / 320 → 94 / 335 on both, re-run adds nothing.
- Every Phase 7 write is honoured at ALL only; `ALLOWED_SCOPES` is unchanged until 7G.
- **Transport (7A-M2):** `transport.read` / `.manage` / `.assign` count only at ALL; portal accounts never pass (`transport.policy.ts`). Driver licence numbers are shown in full only with `transport.manage`, masked otherwise; licence scans are readable only with `transport.manage`. Transport settings (`features.transport`) may be changed with `transport.manage` (ALL) or `settings.manage` (`canEditTransportSettings`).

### Fees (Phase 5, decisions FC6, FC13, FC17; owner 2026-11-20)
- **Catalog 86 / 13 / 312:** new `fee.concession.approve` — Principal (+ Super Admin). Principal also gets `fee.refund`. **Synced to development and Test 2026-11-20** (owner-approved; dry run, one guarded transaction each, 309 → 312, all 13 roles exact).
- **Maker-checker:** concessions are proposed with `fee.concession.manage` (Accountant) and approved with `fee.concession.approve`; approver ≠ proposer, Super Admin included. Receipt cancellation (`fee.refund`) is refused for the person who collected that payment. Role-level invariants in `tests/unit/rbac-matrix.test.ts`.
- **Parent CHILDREN / Student SELF** (`fee.read`, `fee.pay.online`): refused by `fees.policy` until the Phase 6 guardian / student link exists; no catalog change.
- **Delegated administration side effect:** a non–Super Admin user manager who doesn't hold `fee.concession.approve` and `fee.refund` can no longer modify or assign Principal accounts (`assertCanModifyUser` / `actorCovers`) — intended.

### Promotion, homework and calendar (Phase 4C, AC16–AC18; `homework.manage` owner decision 2026-11-20)
- **Catalog 85 / 13 / 309:** new `homework.manage` — Teacher and Class Teacher at ASSIGNED (only the subject they are allocated in that section, open session; same rule as marks entry), School Admin at ALL, Super Admin. Database sync with KI-073.
- **Promotion:** propose — the section's class teacher (`academic.read` ASSIGNED, own open section) or a `student.promote` holder; confirm — `student.promote` only (School Admin), from the session's last day.
- **Homework read:** `academic.read` ALL, the section's class teacher, or the allocated teacher (own subject).
- **Academic calendar:** read at staff scopes (`academic.read` / `timetable.read` ALL or ASSIGNED); events by `academic.manage`. Parents / students: with the portal (AC20).

### Examinations, marks and results (Phase 4B, AC11–AC13, AC20 — 2026-11-20)
- **Exams and grading scales** (`exam.manage`): Super Admin, School Admin, Principal. School-wide `academic.read` holders read them.
- **Marks entry** (`marks.enter`): ALL scope → any sheet; **ASSIGNED → only the subject the teacher is allocated to in that section** (TeacherAllocation → the login's linked staff record, still active and teaching; open session). Class-teacher status alone does not allow entering marks.
- **Approval** (`marks.approve`: Principal, Vice Principal): approve / return submitted sheets, lock and reopen an exam's marks. **Maker-checker:** nobody approves a sheet they submitted or ever saved marks on (checked against the append-only audit history, not only the last editor). An approver may **correct approved marks alone, with a reason**, until publication (audited as `marks.correct`; the reason stays on the mark row, never in the audit row).
- **Publication** (`result.publish`: Principal, Vice Principal): LOCKED → PUBLISHED, one report-card snapshot per enrolled student; final (KI-091).
- **Results and report cards**: read by `exam.manage`, `marks.approve`, `result.publish`, `result.read` ALL, `reportcard.generate` ALL; class teachers (`result.read` / `reportcard.generate` ASSIGNED) see only their own section in an open session, including the pre-publication preview. Remarks and the PDF need `reportcard.generate`. Parent / Student scopes see nothing until a portal exists (AC20). Out-of-scope records answer NotFound.
