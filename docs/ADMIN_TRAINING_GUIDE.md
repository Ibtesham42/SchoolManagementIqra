# School administrator training guide

**For:** the Super Admin and School Admin at the school. Plain language; no technical knowledge needed. Written 2026-12-22 against the current screens. The IT person's tasks (backups, updates, keys) are in OPERATIONS_RUNBOOK.md.

## 1. The basics
- **Two parts:** the **public website** (anyone can read it) and the **ERP** (staff sign in at `/login`). Parents and students sign in to their own **portal**, which shows only their own child.
- **Everyone sees only what their role allows.** A teacher does not see fees; an accountant does not see marks entry. If someone says "a menu is missing", check their role first (§3).
- **Nothing is ever really deleted** for students, staff, receipts or marks — records are kept and marked inactive. Drafts can be deleted.
- **Everything important is recorded** (who did what, when) in the audit log. Nobody, not even the Super Admin, can change it.
- **Works on a phone.** Every screen works on a mobile phone; tables turn into cards.

## 2. Signing in and passwords
- First sign-in: the person uses the one-time password or activation slip and must choose a new password (at least 10 characters, not a common password, not containing the username).
- **Forgot password:** the "Forgot password" link on `/login` (if e-mail is set up), or you open **Users → the person → Reset password**. A one-time password appears **once** — give it to the person directly, never by a group message.
- **Someone leaves the school:** **Users → the person → Deactivate account** on their last day.
- Keep **two Super Admin accounts** held by two different trusted people. The system will not let you remove the last one.

## 3. Roles (who can do what)
| Role | Typical person | Main work |
|---|---|---|
| Super Admin | Owner / IT lead | Everything, including users, roles, settings, the website assistant |
| School Admin | Office head | Website, users, students, most modules (not payroll) |
| Principal | Principal | Approvals: admissions, leave, certificates, payroll, results |
| Vice Principal | Vice principal | Academics: timetable, allocations, promotion |
| Accountant | Accounts office | Fees, receipts, payroll preparation |
| HR Manager | HR | Staff records, leave rules, staff attendance, salaries |
| Admission Officer | Front office | Admissions, enquiries, roll numbers, certificate preparation |
| Teacher / Class Teacher | Teachers | Attendance, marks, homework for their own classes |
| Transport Manager | Transport | Routes, vehicles, student transport |
| Librarian | Library | Books, issue/return, fines |
| Parent / Student | Families | Portal: attendance, homework, results, fees, notices |

**Two-person rules (by design):** the person who prepares payroll can't approve it; the person who proposes a salary can't decide it; the person who prepares a certificate can't issue it; nobody approves their own salary or leave.

**Custom roles:** **Roles → New** lets you build a role from permissions. You can only give permissions you hold yourself.

## 4. Everyday tasks
| I want to… | Go to |
|---|---|
| Admit a new student | Admissions → New → (Principal approves) |
| Find a student | Students (search by name, admission number or student ID) |
| Give a parent portal access | Students → Portal accounts → print the activation slip |
| Collect a fee | Fees → Collect → the student → print the receipt |
| Cancel a wrong receipt | Fees → Receipts → the receipt → Cancel (with a reason). Receipts are never deleted |
| Publish a notice on the website | Website → Posts → New (Notice) → Save draft → Publish |
| Send a notice to parents in the portal | Notices → New |
| Answer a website enquiry | Enquiries → open it → mark contacted / add a note / close |
| Issue a certificate | Certificates → New (Admission Officer) → Principal issues |
| Check a certificate is genuine | Public page `/verify` with the code printed on it |
| Approve leave | Leave → Approvals |
| See reports | Reports |

## 5. The website
- **Draft first, then Publish.** Visitors never see drafts. "Archive" takes something off the website without losing it.
- **Pages:** Website → Pages (Home, About, Academics, Admissions, Contact). Add sections (banner, text, facts, …) and publish.
- **Notices, news, events:** Website → Posts. Set "Show from / until" to schedule.
- **Gallery and downloads:** photos are resized automatically; downloads must be PDF.
- **Never put private information on the website:** no student names with photos without consent, no phone numbers of staff, no fee details of a particular family.

## 6. The school assistant (website chat)
- **Assistant** in the ERP menu (Super Admin only).
- It answers visitors **only** from the FAQs and the information you publish there. It never sees student, staff or fee records.
- **Add FAQs** for the questions the office gets every day (timings, admission process, uniform, transport).
- **Information items:** write a short, clear text per topic, then **Publish**. Switch an item **off** to hide it at once.
- Personal questions (about a particular child or account) always get your "personal questions" reply — usually "please contact the office".
- Switch the whole assistant off in **Settings** on that page if needed.

## 7. Start of a new session (summary)
Follow OPERATIONS_RUNBOOK.md §9 with the Principal and the Accountant: new session → classes and sections → promotion → fee structures → transport rollover → switch the current session on the agreed day → roll numbers → timetable and calendar → website admission page.

## 8. Privacy reminders
- Aadhaar, medical information, salaries and documents are shown only to people whose role allows it, and Aadhaar is always masked.
- Exports with sensitive columns need a special permission; keep downloaded files off shared computers and delete them when done.
- Never share your password; never sign in for someone else.
- If you think data was seen by the wrong person: don't delete anything, note the time, deactivate the account involved, and tell the owner.

## 9. Getting help
- First check this guide and the role of the person affected (§3).
- "The system is busy. Please try again in a moment." — wait a minute and retry.
- Anything that looks like wrong money, wrong marks or data shown to the wrong person: stop, take a screenshot (without passwords), and report it to the IT person and the owner the same day.
