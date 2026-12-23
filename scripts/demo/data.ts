/**
 * The demo school's made-up content (rules 12 and 13): invented names, phone numbers in one obviously fake block, a
 * placeholder address and no claims about results, awards or numbers. Pure data, the same on every run.
 */
export const PROFILE = {
  name: "Demo Public School",
  shortCode: "DEMO",
  affiliationNo: "",
  board: "",
  email: "office@example.com",
  website: "",
  phones: ["9800000000"],
  address: { line1: "1 Sample Road", line2: "", city: "Sample Town", district: "", state: "Sample State", pinCode: "100001", country: "India" },
  timezone: "Asia/Kolkata",
  locale: "en-IN",
  currency: "INR",
  dateFormat: "DD/MM/YYYY",
  timings: { opensAt: "08:30", closesAt: "13:30", officeHours: "" },
};

/** Class level → section names. */
export const CLASSES = [
  { level: 6, sections: ["A", "B"], monthlyFee: "2400.00" },
  { level: 7, sections: ["A"], monthlyFee: "2500.00" },
  { level: 8, sections: ["A"], monthlyFee: "2600.00" },
  { level: 9, sections: ["A"], monthlyFee: "2900.00" },
] as const;
export const STUDENTS_PER_SECTION = 10;
export const classCode = (level: number) => `C${String(level).padStart(2, "0")}`;

export const SUBJECTS = [
  { code: "ENG", name: "English" },
  { code: "HIN", name: "Hindi" },
  { code: "MAT", name: "Mathematics" },
  { code: "SCI", name: "Science" },
  { code: "SST", name: "Social Science" },
  { code: "CMP", name: "Computer Studies" },
] as const;

/** One teacher per subject, in SUBJECTS order. The Mathematics teacher is the `demo.teacher` login. */
export const TEACHERS = [
  { firstName: "Nandini", lastName: "Kapoor", gender: "FEMALE" },
  { firstName: "Harish", lastName: "Tiwari", gender: "MALE" },
  { firstName: "Kavita", lastName: "Rao", gender: "FEMALE" },
  { firstName: "Imran", lastName: "Siddiqui", gender: "MALE" },
  { firstName: "Leela", lastName: "Thomas", gender: "FEMALE" },
  { firstName: "Gopal", lastName: "Mehta", gender: "MALE" },
] as const;
export const DEMO_TEACHER_INDEX = 2;
export const OFFICE_STAFF = [
  { login: "principal", firstName: "Sudha", lastName: "Verma", gender: "FEMALE", designation: "PRINCIPAL" },
  { login: "accountant", firstName: "Rakesh", lastName: "Bansal", gender: "MALE", designation: "ACCOUNTANT" },
] as const;

const GIRLS = ["Aanya", "Diya", "Fatima", "Ishita", "Kiara", "Meher", "Neha", "Pooja", "Riya", "Sara", "Tanvi", "Zoya", "Anika"];
const BOYS = ["Aarav", "Bilal", "Dev", "Farhan", "Ishaan", "Kabir", "Manav", "Nikhil", "Rohan", "Samir", "Tarun", "Vihaan"];
const FAMILIES = ["Sharma", "Khan", "Patel", "Das", "Joseph", "Reddy", "Gill", "Bose", "Naidu", "Ansari", "Joshi"];
const MOTHERS = ["Sunita", "Rekha", "Farida", "Anita", "Lakshmi", "Mary", "Geeta"];
const FATHERS = ["Suresh", "Anwar", "Mahesh", "Vinod", "Joseph", "Ramesh"];

/** Fake numbers only: 98000 followed by a counter. */
export const fakePhone = (n: number) => `98000${String(n).padStart(5, "0")}`;

export interface DemoStudent {
  admissionNo: string;
  firstName: string;
  lastName: string;
  dob: string;
  gender: "Male" | "Female";
  level: number;
  section: string;
  guardianRelation: "Mother" | "Father";
  guardianName: string;
  guardianPhone: string;
}

export function demoStudents(startYear: number): DemoStudent[] {
  const out: DemoStudent[] = [];
  for (const c of CLASSES) {
    for (const section of c.sections) {
      for (let i = 0; i < STUDENTS_PER_SECTION; i++) {
        const n = out.length;
        const girl = n % 2 === 0;
        const mother = n % 3 !== 0;
        const lastName = FAMILIES[n % FAMILIES.length];
        out.push({
          admissionNo: `DEMO/${startYear}/${String(n + 1).padStart(4, "0")}`,
          firstName: girl ? GIRLS[(n / 2) % GIRLS.length] : BOYS[((n - 1) / 2) % BOYS.length],
          lastName,
          dob: `${startYear - c.level - 5}-${String((n % 12) + 1).padStart(2, "0")}-${String(((n * 7) % 28) + 1).padStart(2, "0")}`,
          gender: girl ? "Female" : "Male",
          level: c.level,
          section,
          guardianRelation: mother ? "Mother" : "Father",
          guardianName: `${mother ? MOTHERS[n % MOTHERS.length] : FATHERS[n % FATHERS.length]} ${lastName}`,
          guardianPhone: fakePhone(n + 101),
        });
      }
    }
  }
  return out;
}

const iso = (d: Date) => d.toISOString().slice(0, 10);
export function addDays(day: string, n: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return iso(d);
}

/** The April–March school year that contains `today`. */
export function sessionFor(today: string): { name: string; startDate: string; endDate: string; startYear: number } {
  const [y, m] = today.split("-").map(Number);
  const startYear = m >= 4 ? y : y - 1;
  return { name: `${startYear}-${String((startYear + 1) % 100).padStart(2, "0")}`, startDate: `${startYear}-04-01`, endDate: `${startYear + 1}-03-31`, startYear };
}

/** The last `count` Monday–Friday dates before `today`, oldest first, none before `from`. */
export function recentSchoolDays(today: string, from: string, count: number): string[] {
  const out: string[] = [];
  for (let d = addDays(today, -1); d >= from && out.length < count; d = addDays(d, -1)) {
    const weekday = new Date(`${d}T00:00:00Z`).getUTCDay();
    if (weekday !== 0 && weekday !== 6) out.unshift(d);
  }
  return out;
}

/** Mostly present, with a believable scatter of absences and late arrivals. */
export function attendanceStatus(student: number, day: number): "PRESENT" | "ABSENT" | "LATE" {
  const v = (student * 7 + day * 11) % 23;
  return v === 0 || v === 9 ? "ABSENT" : v === 4 ? "LATE" : "PRESENT";
}
/** Marks out of 80, between 38 and 77. */
export const theoryMark = (student: number, subject: number) => String(38 + ((student * 13 + subject * 17) % 40));

export const PERIODS = [
  { startTime: "08:30", endTime: "09:15", kind: "TEACHING", label: "" },
  { startTime: "09:15", endTime: "10:00", kind: "TEACHING", label: "" },
  { startTime: "10:00", endTime: "10:45", kind: "TEACHING", label: "" },
  { startTime: "10:45", endTime: "11:15", kind: "BREAK", label: "Lunch" },
  { startTime: "11:15", endTime: "12:00", kind: "TEACHING", label: "" },
  { startTime: "12:00", endTime: "12:45", kind: "TEACHING", label: "" },
  { startTime: "12:45", endTime: "13:30", kind: "TEACHING", label: "" },
] as const;

export const NOTICES = [
  { title: "Parent-teacher meeting", body: "Class teachers will meet parents this Saturday between 9 am and 12 noon.\nThis is a sample notice for the demo.", audience: "FAMILIES" },
  { title: "Staff meeting on Friday", body: "Please gather in the staff room at 2 pm. This is a sample notice for the demo.", audience: "STAFF" },
] as const;

const link = (label: string, href: string) => ({ label, href });
export const WEBSITE_PAGES: { slug: string; sections: { type: string; content: Record<string, unknown> }[] }[] = [
  {
    slug: "home",
    sections: [
      { type: "hero", content: { heading: "Welcome to Demo Public School", subheading: "This is a demonstration website. All names and details here are samples.", cta: link("Ask about admission", "/admissions") } },
      { type: "highlights", content: { heading: "Why families choose us", items: [
        { title: "Close attention", text: "Sample text: describe class sizes and how teachers support each child." },
        { title: "Learning by doing", text: "Sample text: describe laboratories, projects and reading time." },
        { title: "Life beyond lessons", text: "Sample text: describe sports, music and school events." },
      ] } },
      { type: "latest_posts", content: { heading: "Notices", kind: "NOTICE", count: 3 } },
      { type: "latest_posts", content: { heading: "Upcoming events", kind: "EVENT", count: 3 } },
      { type: "call_to_action", content: { heading: "Thinking of joining us?", text: "Send an enquiry and the school office will reply.", cta: link("Send an enquiry", "/admissions") } },
    ],
  },
  { slug: "about", sections: [{ type: "rich_text", content: { heading: "Our school", body: "This is sample text. The school replaces it with its own introduction from the Website section of the ERP." } }] },
  { slug: "principal-message", sections: [{ type: "rich_text", content: { heading: "A message from the Principal", body: "Dear parents and students,\n\nThis is a sample message. The Principal's own words go here, and can be changed at any time without a developer." } }] },
  { slug: "history-vision", sections: [{ type: "rich_text", content: { heading: "Our vision", body: "This is sample text for the school's history and vision." } }] },
  { slug: "academics", sections: [{ type: "rich_text", content: { heading: "Classes and subjects", body: "The demo school teaches Classes 6 to 9: English, Hindi, Mathematics, Science, Social Science and Computer Studies." } }] },
  { slug: "facilities", sections: [{ type: "highlights", content: { heading: "On the campus", items: [
    { title: "Library", text: "Sample text about the library." },
    { title: "Science laboratory", text: "Sample text about the laboratory." },
    { title: "Playground", text: "Sample text about sports." },
  ] } }] },
  { slug: "admissions", sections: [{ type: "rich_text", content: { heading: "How to apply", body: "This is sample text. Fill in the enquiry form and the school office will explain the next steps." } }] },
  { slug: "contact", sections: [{ type: "contact_details", content: { heading: "Visit or call us", showMap: false } }] },
];

/** `eventInDays` is counted from the day the demo is loaded. */
export const WEBSITE_POSTS: { kind: "NOTICE" | "NEWS" | "EVENT"; title: string; summary: string; body: string; eventInDays?: number; location?: string }[] = [
  { kind: "NOTICE", title: "Admission enquiries are open", summary: "Sample notice for the demo.", body: "Families can send an enquiry from the Admissions page. This is a sample notice." },
  { kind: "NOTICE", title: "School office hours", summary: "Sample notice for the demo.", body: "The office is open from 8 am to 2 pm on school days. This is a sample notice." },
  { kind: "NEWS", title: "Students present their science projects", summary: "Sample news for the demo.", body: "Students showed working models to their classmates. This is a sample news item." },
  { kind: "EVENT", title: "Annual sports day", summary: "Sample event for the demo.", body: "Races and team games for every class. This is a sample event.", eventInDays: 21, location: "School playground" },
  { kind: "EVENT", title: "Reading week", summary: "Sample event for the demo.", body: "A week of stories and library visits. This is a sample event.", eventInDays: 35, location: "School library" },
];
