import { prisma } from "@/lib/db";
import { audit, type AuditActor } from "@/lib/audit";
import { toCsv } from "@/lib/csv";
import { ConflictError } from "@/lib/errors";
import { todayInTimeZone } from "@/lib/format";
import { authorizeExport, authorize, type AuthContext } from "@/lib/rbac/authorize";
import { readLibraryDeskTx } from "@/modules/settings/settings.service";
import { borrowerLabels } from "./desk.service";
import { daysLate } from "./library-rules";
import { assertDeskRead, assertLibraryRead } from "./library.policy";
import type { LibraryReportQuery } from "./library.schemas";

/**
 * Phase 7B-M5 — library reports (PHASE_7_PLAN 7B-M5). Reports that name borrowers (overdue, issue register, fines) need
 * `library.issue` / `library.manage` at ALL; the accession register and the stock verification sheet need any library
 * read. CSV additionally needs `export.run`; ≤ 5,000 rows, formula-safe (lib/csv), audited with filters and row count
 * only. The screen shows the first 100 rows.
 */
const actorOf = (ctx: AuthContext): AuditActor => ({ userId: ctx.userId, label: ctx.username, ipHash: ctx.ipHash, requestId: ctx.requestId });
export const MAX_CSV_ROWS = 5000;
const iso = (d: Date) => d.toISOString().slice(0, 10);
const KIND = { OVERDUE: "Late return", LOST: "Lost book", DAMAGED: "Damaged book" } as const;
const STATUS = { OPEN: "Open", CHARGED: "Added to fees", WAIVED: "Waived", SETTLED: "Settled" } as const;
const COPY = { AVAILABLE: "Available", ISSUED: "Issued", LOST: "Lost", DAMAGED: "Damaged", WITHDRAWN: "Withdrawn" } as const;
const SOURCE = { PURCHASE: "Purchase", DONATION: "Donation", OTHER: "Other" } as const;

export const LIBRARY_REPORTS = {
  overdue: { title: "Overdue books", names: true },
  issues: { title: "Issue register", names: true },
  fines: { title: "Fines register", names: true },
  accession: { title: "Accession register", names: false },
  stock: { title: "Stock verification sheet", names: false },
} as const;
export type LibraryReportName = keyof typeof LIBRARY_REPORTS;

function assertReport(ctx: AuthContext, report: LibraryReportName) {
  if (LIBRARY_REPORTS[report].names) assertDeskRead(ctx);
  else assertLibraryRead(ctx);
}

export interface ReportTable {
  title: string;
  header: string[];
  rows: (string | number | null)[][];
  total: number;
}

/** UTC instant of 00:00 on a school-local date (review L-1): the zone's offset at that moment, via Intl. */
export function localDayStartUtc(day: string, timeZone: string): Date {
  const guess = Date.parse(`${day}T00:00:00.000Z`);
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }).formatToParts(new Date(guess)).map((p) => [p.type, p.value]));
  const asLocal = Date.parse(`${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}.000Z`);
  return new Date(guess - (asLocal - guess));
}

async function reportTable(q: LibraryReportQuery, limit: number): Promise<ReportTable> {
  const desk = await readLibraryDeskTx(prisma);
  const today = todayInTimeZone(desk.timezone);
  const range = { ...(q.from ? { gte: new Date(q.from) } : {}), ...(q.to ? { lte: new Date(q.to) } : {}) };
  const title = LIBRARY_REPORTS[q.report].title;
  const take = limit + 1; // one more than shown, to know whether it is cut

  if (q.report === "overdue" || q.report === "issues") {
    const where = q.report === "overdue" ? { returnedOn: null, dueOn: { lt: new Date(today) } } : { issuedOn: range };
    const [total, rows] = await Promise.all([
      prisma.libraryLoan.count({ where }),
      prisma.libraryLoan.findMany({
        where,
        orderBy: q.report === "overdue" ? [{ dueOn: "asc" }, { id: "asc" }] : [{ issuedOn: "desc" }, { id: "asc" }],
        take,
        select: { borrowerKind: true, studentId: true, employeeId: true, issuedOn: true, dueOn: true, returnedOn: true, renewals: true, copy: { select: { accessionNo: true, book: { select: { title: true } } } } },
      }),
    ]);
    const labels = await borrowerLabels(rows);
    const who = (r: (typeof rows)[number]) => labels.get((r.studentId ?? r.employeeId)!) ?? { code: "", name: "(record removed)" };
    if (q.report === "overdue") {
      return { title, total, header: ["Borrower", "ID", "Type", "Accession no.", "Title", "Issued", "Due", "Days late"], rows: rows.map((r) => [who(r).name, who(r).code, r.borrowerKind === "STUDENT" ? "Student" : "Staff", r.copy.accessionNo, r.copy.book.title, iso(r.issuedOn), iso(r.dueOn), daysLate(iso(r.dueOn), today)]) };
    }
    return { title, total, header: ["Issued", "Borrower", "ID", "Type", "Accession no.", "Title", "Due", "Returned", "Renewals"], rows: rows.map((r) => [iso(r.issuedOn), who(r).name, who(r).code, r.borrowerKind === "STUDENT" ? "Student" : "Staff", r.copy.accessionNo, r.copy.book.title, iso(r.dueOn), r.returnedOn ? iso(r.returnedOn) : "", r.renewals]) };
  }

  if (q.report === "fines") {
    const next = (day: string) => new Date(Date.parse(`${day}T00:00:00.000Z`) + 86_400_000).toISOString().slice(0, 10);
    const where = { createdAt: { ...(q.from ? { gte: localDayStartUtc(q.from, desk.timezone) } : {}), ...(q.to ? { lt: localDayStartUtc(next(q.to), desk.timezone) } : {}) } };
    const [total, rows] = await Promise.all([
      prisma.libraryFine.count({ where }),
      prisma.libraryFine.findMany({
        where,
        orderBy: [{ createdAt: "desc" }, { id: "asc" }],
        take,
        select: { createdAt: true, kind: true, amount: true, status: true, loan: { select: { borrowerKind: true, studentId: true, employeeId: true, copy: { select: { accessionNo: true } } } } },
      }),
    ]);
    const labels = await borrowerLabels(rows.map((r) => r.loan));
    return {
      title,
      total,
      header: ["Date", "Borrower", "ID", "Type", "Accession no.", "Fine", "Amount (₹)", "Status"],
      rows: rows.map((r) => {
        const w = labels.get((r.loan.studentId ?? r.loan.employeeId)!) ?? { code: "", name: "(record removed)" };
        return [todayInTimeZone(desk.timezone, r.createdAt), w.name, w.code, r.loan.borrowerKind === "STUDENT" ? "Student" : "Staff", r.loan.copy.accessionNo, KIND[r.kind], r.amount.toFixed(2), STATUS[r.status]];
      }),
    };
  }

  // accession / stock: copies of books in the catalogue.
  const where = q.report === "stock" ? { status: { not: "WITHDRAWN" as const }, book: { deletedAt: null } } : { book: { deletedAt: null } };
  const [total, rows] = await Promise.all([
    prisma.libraryCopy.count({ where }),
    prisma.libraryCopy.findMany({
      where,
      orderBy: q.report === "stock" ? [{ book: { callNo: "asc" } }, { accessionNo: "asc" }] : [{ accessionNo: "asc" }],
      take,
      select: { accessionNo: true, status: true, acquiredOn: true, source: true, price: true, withdrawnReason: true, book: { select: { title: true, authors: true, callNo: true, isbn: true, category: { select: { name: true } } } } },
    }),
  ]);
  if (q.report === "stock") {
    return { title, total, header: ["Call no.", "Accession no.", "Title", "Author(s)", "Status in system", "Found on shelf (tick)", "Remarks"], rows: rows.map((r) => [r.book.callNo ?? "", r.accessionNo, r.book.title, r.book.authors, COPY[r.status], "", ""]) };
  }
  return {
    title,
    total,
    header: ["Accession no.", "Title", "Author(s)", "Category", "ISBN", "Call no.", "Acquired", "Source", "Price (₹)", "Status", "Withdrawn reason"],
    rows: rows.map((r) => [r.accessionNo, r.book.title, r.book.authors, r.book.category.name, r.book.isbn ?? "", r.book.callNo ?? "", r.acquiredOn ? iso(r.acquiredOn) : "", SOURCE[r.source], r.price?.toFixed(2) ?? "", COPY[r.status], r.withdrawnReason ?? ""]),
  };
}

/** Screen view: the first 100 rows and the total. */
export async function viewLibraryReport(ctx: AuthContext, q: LibraryReportQuery) {
  assertReport(ctx, q.report);
  const t = await reportTable(q, 100);
  return { ...t, rows: t.rows.slice(0, 100), cut: t.total > 100 };
}

export async function exportLibraryReport(ctx: AuthContext, q: LibraryReportQuery): Promise<{ csv: string; rows: number; fileName: string }> {
  authorizeExport(ctx);
  assertReport(ctx, q.report);
  const t = await reportTable(q, MAX_CSV_ROWS);
  if (t.total > MAX_CSV_ROWS) throw new ConflictError(`This report has more than ${MAX_CSV_ROWS} rows; narrow the dates and try again.`);
  const csv = toCsv(t.header, t.rows);
  await prisma.$transaction((tx) => audit(tx, actorOf(ctx), { action: "library_report.export", entityType: "LibraryReport", entityId: q.report, after: { report: q.report, filters: { from: q.from, to: q.to }, rows: t.rows.length, format: "csv" } }));
  return { csv, rows: t.rows.length, fileName: `library-${q.report}-${new Date().toISOString().slice(0, 10)}.csv` };
}
