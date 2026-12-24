import type { ReactNode } from "react";
import Link from "next/link";
import { ArrowRight, Check, ClipboardList, IdCard, MessageSquareText, UserRoundCog, type LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";

/** Building blocks of the ERP home page. Presentation only: the page decides what each user gets. */

export function StatTile({ href, label, value, note, icon: Icon, attention = false }: { href: string; label: string; value: number; note?: string; icon: LucideIcon; attention?: boolean }) {
  return (
    <Link href={href} className={cn("flex h-full flex-col gap-2 rounded-xl border p-4 outline-none hover:border-primary focus-visible:ring-3 focus-visible:ring-ring/50", attention && "border-primary/50")}>
      <span className="flex min-h-10 items-start justify-between gap-2 text-sm font-medium lg:min-h-0 text-muted-foreground">
        {label}
        <Icon className="size-5 shrink-0 text-primary" aria-hidden="true" />
      </span>
      <span>
        <span className="block text-3xl font-semibold tracking-tight tabular-nums">{value.toLocaleString("en-IN")}</span>
        {note && <span className={cn("text-xs text-muted-foreground", attention && "font-medium text-primary")}>{note}</span>}
      </span>
    </Link>
  );
}

export interface DashboardNumbers {
  students: { active: number; ownSectionsOnly: boolean } | null;
  staff: number | null;
  applications: { waiting: number; drafts: number } | null;
  newEnquiries: number | null;
}

export function DashboardStats({ students, staff, applications, newEnquiries }: DashboardNumbers) {
  const tiles: ReactNode[] = [];
  if (students) tiles.push(<StatTile key="students" href="/erp/students" label="Active students" value={students.active} note={students.ownSectionsOnly ? "In your sections" : undefined} icon={IdCard} />);
  if (staff !== null) tiles.push(<StatTile key="staff" href="/erp/hr" label="Current staff" value={staff} icon={UserRoundCog} />);
  if (applications)
    tiles.push(
      <StatTile
        key="applications"
        href="/erp/admissions"
        label="Applications to decide"
        value={applications.waiting}
        note={applications.drafts > 0 ? `${applications.drafts} unfinished draft${applications.drafts === 1 ? "" : "s"}` : undefined}
        icon={ClipboardList}
        attention={applications.waiting > 0}
      />,
    );
  if (newEnquiries !== null) tiles.push(<StatTile key="enquiries" href="/erp/enquiries" label="New enquiries" value={newEnquiries} note={newEnquiries > 0 ? "Waiting for a reply" : undefined} icon={MessageSquareText} attention={newEnquiries > 0} />);
  if (tiles.length === 0) return null;
  return (
    <section aria-labelledby="numbers-heading">
      <h2 id="numbers-heading" className="sr-only">
        School at a glance
      </h2>
      <ul className={cn("grid gap-3", tiles.length > 1 && "grid-cols-2", tiles.length > 2 && "lg:grid-cols-4")}>
        {tiles.map((t, i) => (
          <li key={i}>{t}</li>
        ))}
      </ul>
    </section>
  );
}

const STEPS = [
  { key: "schoolDetails", href: "/erp/settings", title: "Fill in the school's details", text: "Name, address and logo appear on the website, receipts and certificates." },
  { key: "session", href: "/erp/settings/sessions", title: "Create the academic session", text: "Classes, attendance, exams and fees all belong to a session." },
  { key: "classes", href: "/erp/academic/classes", title: "Add classes and sections", text: "Students are placed in a section when their admission is approved." },
  { key: "staff", href: "/erp/hr/employees", title: "Add your staff", text: "Teachers and office staff, with logins for those who need one." },
  { key: "students", href: "/erp/admissions", title: "Admit your first student", text: "Start an application, or import a list from the Students page." },
] as const;

export type SetupProgress = Record<(typeof STEPS)[number]["key"], boolean>;

/** A real sequence: each step needs the one before it, so the first open one is highlighted. */
export function SetupChecklist({ progress }: { progress: SetupProgress }) {
  const next = STEPS.find((s) => !progress[s.key])?.key;
  const done = STEPS.filter((s) => progress[s.key]).length;
  return (
    <section aria-labelledby="setup-heading" className="overflow-hidden rounded-xl border">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 border-b px-4 py-3 sm:px-5">
        <h2 id="setup-heading" className="text-lg font-semibold">
          Set up your school
        </h2>
        <p className="text-sm text-muted-foreground">
          {done} of {STEPS.length} done
        </p>
      </div>
      <ol className="divide-y">
        {STEPS.map((s, i) => {
          const isDone = progress[s.key];
          const isNext = s.key === next;
          return (
            <li key={s.key} className={cn(isNext && "bg-accent")}>
              <Link href={s.href} className="flex min-h-14 items-center gap-3 px-4 py-3 outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset sm:gap-4 sm:px-5">
                <span className={cn("grid size-7 shrink-0 place-items-center rounded-full border text-sm font-semibold", isDone && "border-primary bg-primary text-primary-foreground", isNext && "border-primary text-primary")}>
                  {isDone ? <Check className="size-4" aria-hidden="true" /> : i + 1}
                </span>
                <span className="min-w-0 flex-1">
                  <span className={cn("block font-medium", isDone && "text-muted-foreground")}>
                    {s.title}
                    {isDone && <span className="sr-only"> (done)</span>}
                  </span>
                  {!isDone && <span className="block text-sm text-muted-foreground">{s.text}</span>}
                </span>
                {isNext && <ArrowRight className="size-5 shrink-0 text-primary" aria-hidden="true" />}
              </Link>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

export interface QuickLink {
  href: string;
  label: string;
  icon: LucideIcon;
}

export function QuickLinks({ links }: { links: QuickLink[] }) {
  return (
    <section aria-labelledby="quick-heading" className="grid gap-3">
      <h2 id="quick-heading" className="text-lg font-semibold">
        Common tasks
      </h2>
      <ul className="grid grid-cols-2 gap-3 md:grid-cols-3">
        {links.map((q) => (
          <li key={q.href}>
            <Link href={q.href} className="flex h-full min-h-14 items-center gap-3 rounded-xl border p-3 text-sm leading-tight font-medium outline-none hover:border-primary focus-visible:ring-3 focus-visible:ring-ring/50 sm:p-4">
              <q.icon className="size-5 shrink-0 text-primary" aria-hidden="true" />
              {q.label}
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

const USAGE_LABEL: Record<string, string> = { "email.sent": "Emails sent", "ai.requests": "AI answers", "media.uploads": "Photo uploads" };

export function UsagePanel({ usage }: { usage: { metric: string; used: number; cap: number; level: "ok" | "warning" | "exhausted" }[] }) {
  return (
    <section aria-labelledby="usage-heading" className="rounded-xl border p-4 sm:p-5">
      <h2 id="usage-heading" className="text-lg font-semibold">
        Free-tier usage today
      </h2>
      <p className="mt-1 text-sm text-muted-foreground">When a daily limit is reached the feature pauses until tomorrow. Nothing is charged.</p>
      <dl className="mt-4 grid gap-4 sm:grid-cols-3">
        {usage.map((u) => (
          <div key={u.metric}>
            <dt className="text-sm font-medium">{USAGE_LABEL[u.metric] ?? u.metric}</dt>
            <dd className="text-sm text-muted-foreground">
              {u.cap === 0 ? "Turned off" : `${u.used} of ${u.cap}`}
              {u.cap > 0 && u.level !== "ok" && <span className="font-medium text-destructive">{u.level === "warning" ? " · close to the limit" : " · paused"}</span>}
              {u.cap > 0 && (
                <span className="mt-2 block h-1.5 overflow-hidden rounded-full bg-muted" aria-hidden="true">
                  <span className={cn("block h-full rounded-full bg-primary", u.level !== "ok" && "bg-destructive")} style={{ width: `${Math.min(100, (u.used / u.cap) * 100)}%` }} />
                </span>
              )}
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
