import { prisma, type Tx } from "@/lib/db";
import { audit, type AuditActor } from "@/lib/audit";
import { isTransactionBusy, isUniqueViolationOf } from "@/lib/db-errors";
import { ConflictError, NotFoundError, ServiceBusyError, ValidationError } from "@/lib/errors";
import { todayInTimeZone } from "@/lib/format";
import { readTable, toXlsx } from "@/lib/import/tabular";
import { toCsv } from "@/lib/csv";
import type { AuthContext } from "@/lib/rbac/authorize";
import { ensureSequenceAtLeast, formatSequence, LEGACY_SEQ_MAX, nextSequenceBlock, sequenceKey } from "@/lib/sequence";
import { readLibraryNumberingTx } from "@/modules/settings/settings.service";
import { getSchoolTimezone } from "@/modules/settings/settings.public";
import { IMPORT_HEADER, authorsKeyOf, planCatalogueImport, type ImportPlan } from "./catalogue-import.rules";
import { ACCESSION_SEQUENCE, DEFAULT_ACCESSION_FORMAT, accessionFormatProblem, accessionSeqOf, categoryProblem, nameKeyOf } from "./library-rules";
import { assertLibraryManage, assertLibraryRead } from "./library.policy";
import type { AddCopiesInput, CatalogueFilter, CategoryActiveInput, CopyStatusInput, CreateBookInput, CreateCategoryInput, RenameCategoryInput, UpdateBookInput, UpdateCopyInput } from "./library.schemas";
import { lockBookTx, lockCategoryTx, lockCopyTx, setLockTimeout, shareCategoryTx } from "./library.tx";

/**
 * Phase 7B-M2 — the catalogue (PHASE_7_PLAN.md §5 migration F; O14; owner L1). `library.read` (ALL) lists and views —
 * never borrower names; `library.manage` (ALL) changes. Every change: one transaction, row locks (category → book →
 * copies), optimistic version, audit in the same transaction. Accession numbers come only from lib/sequence (rule 4)
 * or are legacy numbers kept verbatim; the counter is moved past imported numbers that follow the format.
 */
const actorOf = (ctx: AuthContext): AuditActor => ({ userId: ctx.userId, label: ctx.username, ipHash: ctx.ipHash, requestId: ctx.requestId });
const CATEGORY_KEY = { index: "library_category_name_key_key", fields: ["name_key"] };
const ACCESSION_KEY = { index: "library_copy_accession_no_key", fields: ["accession_no"] };
const PAGE_SIZE = 25;

const busy = (e: unknown): never => {
  if (isTransactionBusy(e)) throw new ServiceBusyError();
  if (isUniqueViolationOf(e, CATEGORY_KEY)) throw new ValidationError("A category with this name already exists.", [{ path: "name", message: "Already exists." }]);
  if (isUniqueViolationOf(e, ACCESSION_KEY)) throw new ConflictError("An accession number is already used by another copy. Reload and try again.");
  throw e;
};

// ─── Categories (L1) ──────────────────────────────────────────────────────────────────────────────────────────────

export async function listCategories(ctx: AuthContext) {
  assertLibraryRead(ctx);
  const rows = await prisma.libraryCategory.findMany({
    orderBy: [{ isActive: "desc" }, { nameKey: "asc" }],
    take: 300, // a school's categories; bounded
    select: { id: true, name: true, isActive: true, version: true, _count: { select: { books: { where: { deletedAt: null } } } } },
  });
  return rows.map(({ _count, ...c }) => ({ ...c, books: _count.books }));
}

export async function createCategory(ctx: AuthContext, input: CreateCategoryInput) {
  assertLibraryManage(ctx);
  try {
    return await prisma.$transaction(async (tx) => {
      const c = await tx.libraryCategory.create({ data: { name: input.name, nameKey: nameKeyOf(input.name) }, select: { id: true } });
      await audit(tx, actorOf(ctx), { action: "library.category.create", entityType: "LibraryCategory", entityId: c.id, after: { name: input.name } });
      return c;
    });
  } catch (e) {
    return busy(e);
  }
}

export async function renameCategory(ctx: AuthContext, input: RenameCategoryInput) {
  assertLibraryManage(ctx);
  try {
    await prisma.$transaction(async (tx) => {
      await lockCategoryTx(tx, input.id, input.version);
      const before = await tx.libraryCategory.findUniqueOrThrow({ where: { id: input.id }, select: { name: true } });
      if (before.name === input.name) return;
      await tx.libraryCategory.update({ where: { id: input.id }, data: { name: input.name, nameKey: nameKeyOf(input.name), version: { increment: 1 } } });
      await audit(tx, actorOf(ctx), { action: "library.category.rename", entityType: "LibraryCategory", entityId: input.id, before, after: { name: input.name } });
    });
  } catch (e) {
    busy(e);
  }
}

/** L1: deactivate / reactivate; never delete. Books keep a deactivated category; it can't be given to a book. */
export async function setCategoryActive(ctx: AuthContext, input: CategoryActiveInput) {
  assertLibraryManage(ctx);
  try {
    await prisma.$transaction(async (tx) => {
      const locked = await lockCategoryTx(tx, input.id, input.version);
      if (locked.isActive === input.active) return;
      await tx.libraryCategory.update({ where: { id: input.id }, data: { isActive: input.active, version: { increment: 1 } } });
      await audit(tx, actorOf(ctx), { action: input.active ? "library.category.activate" : "library.category.deactivate", entityType: "LibraryCategory", entityId: input.id, before: { isActive: locked.isActive }, after: { isActive: input.active } });
    });
  } catch (e) {
    busy(e);
  }
}

// ─── Books ────────────────────────────────────────────────────────────────────────────────────────────────────────

const COPY_COUNTS = ["AVAILABLE", "ISSUED", "LOST", "DAMAGED", "WITHDRAWN"] as const;

/** Catalogue search: title, author, ISBN, call number or a copy's accession number; paginated (25). */
export async function listBooks(ctx: AuthContext, filter: CatalogueFilter) {
  assertLibraryRead(ctx);
  const q = filter.q.trim();
  const isbnish = q.replace(/[\s-]/g, "").toUpperCase();
  const where = {
    deletedAt: null,
    ...(filter.category ? { categoryId: filter.category } : {}),
    ...(q
      ? {
          OR: [
            { titleKey: { contains: nameKeyOf(q) } },
            { authors: { contains: q, mode: "insensitive" as const } },
            { callNo: { contains: q, mode: "insensitive" as const } },
            ...(/^[0-9X]{10,13}$/.test(isbnish) ? [{ isbn: isbnish }] : []),
            { copies: { some: { accessionNo: q.toUpperCase().replace(/\s+/g, "") } } },
          ],
        }
      : {}),
  };
  const [total, rows] = await Promise.all([
    prisma.libraryBook.count({ where }),
    prisma.libraryBook.findMany({
      where,
      orderBy: [{ titleKey: "asc" }, { id: "asc" }],
      skip: (filter.page - 1) * PAGE_SIZE,
      take: PAGE_SIZE,
      select: { id: true, title: true, authors: true, isbn: true, callNo: true, category: { select: { id: true, name: true, isActive: true } } },
    }),
  ]);
  const counts = rows.length
    ? await prisma.libraryCopy.groupBy({ by: ["bookId", "status"], where: { bookId: { in: rows.map((r) => r.id) } }, _count: { _all: true } })
    : [];
  const byBook = new Map<string, Record<(typeof COPY_COUNTS)[number], number>>();
  for (const c of counts) {
    const m = byBook.get(c.bookId) ?? { AVAILABLE: 0, ISSUED: 0, LOST: 0, DAMAGED: 0, WITHDRAWN: 0 };
    m[c.status] = c._count._all;
    byBook.set(c.bookId, m);
  }
  return {
    total,
    page: filter.page,
    pageSize: PAGE_SIZE,
    rows: rows.map((r) => ({ ...r, copies: byBook.get(r.id) ?? { AVAILABLE: 0, ISSUED: 0, LOST: 0, DAMAGED: 0, WITHDRAWN: 0 } })),
  };
}

export async function getBook(ctx: AuthContext, id: string) {
  assertLibraryRead(ctx);
  const book = await prisma.libraryBook.findFirst({
    where: { id, deletedAt: null },
    select: {
      id: true, title: true, authors: true, publisher: true, edition: true, publishedYear: true, isbn: true, language: true, callNo: true, version: true,
      category: { select: { id: true, name: true, isActive: true } },
      copies: {
        orderBy: [{ accessionNo: "asc" }],
        take: 500, // copies of one title; bounded
        select: { id: true, accessionNo: true, status: true, acquiredOn: true, source: true, price: true, withdrawnReason: true, version: true },
      },
    },
  });
  if (!book) throw new NotFoundError("Book not found.");
  return { ...book, copies: book.copies.map((c) => ({ ...c, price: c.price?.toFixed(2) ?? null })) };
}

async function assertCategoryUsable(tx: Tx, categoryId: string, currentCategoryId: string | null) {
  const cat = await shareCategoryTx(tx, categoryId).catch((e: unknown) => {
    if (e instanceof NotFoundError) throw new ValidationError("Choose a category.", [{ path: "categoryId", message: "Choose a category." }]);
    throw e;
  });
  const problem = categoryProblem(cat, currentCategoryId);
  if (problem) throw new ValidationError(problem, [{ path: "categoryId", message: problem }]);
}

const bookData = (input: CreateBookInput) => ({ ...input, titleKey: nameKeyOf(input.title) });

export async function createBook(ctx: AuthContext, input: CreateBookInput) {
  assertLibraryManage(ctx);
  try {
    return await prisma.$transaction(async (tx) => {
      await assertCategoryUsable(tx, input.categoryId, null);
      const b = await tx.libraryBook.create({ data: bookData(input), select: { id: true } });
      await audit(tx, actorOf(ctx), { action: "library.book.create", entityType: "LibraryBook", entityId: b.id, after: input });
      return b;
    });
  } catch (e) {
    return busy(e);
  }
}

export async function updateBook(ctx: AuthContext, input: UpdateBookInput) {
  assertLibraryManage(ctx);
  const { id, version, ...data } = input;
  try {
    await prisma.$transaction(async (tx) => {
      const locked = await lockBookTx(tx, id, version);
      await assertCategoryUsable(tx, data.categoryId, locked.categoryId);
      const before = await tx.libraryBook.findUniqueOrThrow({ where: { id }, select: { title: true, authors: true, publisher: true, edition: true, publishedYear: true, isbn: true, language: true, callNo: true, categoryId: true } });
      await tx.libraryBook.update({ where: { id }, data: { ...bookData(data), version: { increment: 1 } } });
      await audit(tx, actorOf(ctx), { action: "library.book.update", entityType: "LibraryBook", entityId: id, before, after: data });
    });
  } catch (e) {
    busy(e);
  }
}

/** Removes a title entered by mistake (soft delete): refused once any copy exists that isn't withdrawn, or any copy was ever lent. */
export async function removeBook(ctx: AuthContext, input: { id: string; version: number }) {
  assertLibraryManage(ctx);
  try {
    await prisma.$transaction(async (tx) => {
      await lockBookTx(tx, input.id, input.version);
      // Review 7B-M3 L-2: lock the copies too (book → copies order), so a concurrent reinstate can't leave an AVAILABLE copy on a removed book.
      await tx.$queryRaw`SELECT id FROM library_copy WHERE book_id = ${input.id} ORDER BY id FOR UPDATE`;
      const [live, loans] = await Promise.all([
        tx.libraryCopy.count({ where: { bookId: input.id, status: { not: "WITHDRAWN" } } }),
        tx.libraryLoan.count({ where: { copy: { bookId: input.id } } }),
      ]);
      if (live > 0) throw new ConflictError("This book still has copies. Withdraw them first.");
      if (loans > 0) throw new ConflictError("Copies of this book have been lent, so it stays in the catalogue for the records.");
      await tx.libraryBook.update({ where: { id: input.id }, data: { deletedAt: new Date(), version: { increment: 1 } } });
      await audit(tx, actorOf(ctx), { action: "library.book.remove", entityType: "LibraryBook", entityId: input.id });
    });
  } catch (e) {
    busy(e);
  }
}

// ─── Copies and accession numbers (O14) ───────────────────────────────────────────────────────────────────────────

type Numbering = { format: string; code: string | null; key: string };

async function numberingTx(tx: Tx): Promise<Numbering> {
  const s = await readLibraryNumberingTx(tx);
  const format = s.accessionFormat ?? DEFAULT_ACCESSION_FORMAT;
  const problem = accessionFormatProblem(format);
  if (problem) throw new ConflictError(`The library accession number format in Settings is invalid (${problem}). Ask a Super Admin to fix it.`);
  if (format.includes("{CODE}") && !s.shortCode) throw new ConflictError("Set the school short code in Settings before numbering library copies.");
  return { format, code: s.shortCode, key: sequenceKey(ACCESSION_SEQUENCE, format, {}) };
}

/** `n` new accession numbers from the sequence, skipping any already taken by a legacy copy. */
async function generateAccessionsTx(tx: Tx, num: Numbering, n: number): Promise<string[]> {
  const out: string[] = [];
  for (let attempt = 0; out.length < n; attempt++) {
    if (attempt > 20) throw new ConflictError("Couldn't find free accession numbers. Ask a Super Admin to check the numbering settings.");
    const want = n - out.length;
    const first = await nextSequenceBlock(tx, num.key, want);
    const candidates = Array.from({ length: want }, (_, i) => formatSequence(num.format, first + i, { code: num.code ?? undefined }));
    const taken = new Set((await tx.libraryCopy.findMany({ where: { accessionNo: { in: candidates } }, select: { accessionNo: true } })).map((c) => c.accessionNo));
    out.push(...candidates.filter((c) => !taken.has(c) && !out.includes(c)));
  }
  return out;
}

/** Legacy numbers kept verbatim: refused if taken; the counter moves past those that follow the format. */
async function reserveLegacyTx(tx: Tx, num: Numbering, numbers: readonly string[]) {
  const taken = (await tx.libraryCopy.findMany({ where: { accessionNo: { in: [...numbers] } }, select: { accessionNo: true }, take: numbers.length })).map((c) => c.accessionNo);
  if (taken.length) throw new ValidationError(`Already in the catalogue: ${taken.slice(0, 5).join(", ")}.`, [{ path: "accessionNos", message: "Some numbers are already used." }]);
  // Phase 7 closure (same rule as review 7F-M2 M1): a typo like ACC/99999999999 must not push the shared counter to
  // the int4 limit and block every later copy — such a number is refused, never used to raise the counter.
  const tooBig = numbers.filter((a) => (accessionSeqOf(a, num.format, num.code) ?? 0) > LEGACY_SEQ_MAX);
  if (tooBig.length) throw new ValidationError(`These accession numbers follow the ERP's format with a serial above ${LEGACY_SEQ_MAX.toLocaleString("en-IN")}; check them for a typo: ${tooBig.slice(0, 5).join(", ")}.`, [{ path: "accessionNos", message: "Serial too large." }]);
  const top = Math.max(0, ...numbers.map((a) => accessionSeqOf(a, num.format, num.code) ?? 0));
  if (top > 0) await ensureSequenceAtLeast(tx, num.key, top);
}

export async function addCopies(ctx: AuthContext, input: AddCopiesInput) {
  assertLibraryManage(ctx);
  try {
    return await prisma.$transaction(async (tx) => {
      await lockBookTx(tx, input.bookId);
      const num = await numberingTx(tx);
      let numbers: string[];
      if (input.accession === "AUTO") numbers = await generateAccessionsTx(tx, num, input.count ?? 1);
      else {
        await reserveLegacyTx(tx, num, input.numbers);
        numbers = input.numbers;
      }
      await tx.libraryCopy.createMany({ data: numbers.map((accessionNo) => ({ bookId: input.bookId, accessionNo, acquiredOn: input.acquiredOn ? new Date(input.acquiredOn) : null, source: input.source, price: input.price })) });
      await audit(tx, actorOf(ctx), { action: "library.copy.add", entityType: "LibraryBook", entityId: input.bookId, after: { accession: input.accession, accessionNos: numbers, source: input.source, price: input.price, acquiredOn: input.acquiredOn } });
      return { accessionNos: numbers };
    });
  } catch (e) {
    return busy(e);
  }
}

export async function updateCopy(ctx: AuthContext, input: UpdateCopyInput) {
  assertLibraryManage(ctx);
  try {
    await prisma.$transaction(async (tx) => {
      await lockCopyTx(tx, input.id, input.version);
      const before = await tx.libraryCopy.findUniqueOrThrow({ where: { id: input.id }, select: { acquiredOn: true, source: true, price: true } });
      await tx.libraryCopy.update({ where: { id: input.id }, data: { acquiredOn: input.acquiredOn ? new Date(input.acquiredOn) : null, source: input.source, price: input.price, version: { increment: 1 } } });
      await audit(tx, actorOf(ctx), { action: "library.copy.update", entityType: "LibraryCopy", entityId: input.id, before: { ...before, price: before.price?.toFixed(2) ?? null }, after: { acquiredOn: input.acquiredOn, source: input.source, price: input.price } });
    });
  } catch (e) {
    busy(e);
  }
}

/**
 * AVAILABLE ⇄ WITHDRAWN from the catalogue (a reason is kept). A lost or damaged copy that turns up / is repaired may be
 * made AVAILABLE again. An issued copy (open loan) can't be changed here — the desk returns it first (M3).
 */
export async function setCopyStatus(ctx: AuthContext, input: CopyStatusInput) {
  assertLibraryManage(ctx);
  try {
    await prisma.$transaction(async (tx) => {
      const locked = await lockCopyTx(tx, input.id, input.version);
      if (locked.status === input.status) return;
      if (locked.status === "ISSUED" || (await tx.libraryLoan.count({ where: { copyId: input.id, returnedOn: null } })) > 0) {
        throw new ConflictError("This copy is on loan. Return it at the desk first.");
      }
      const withdrawnReason = input.status === "WITHDRAWN" ? input.reason : null;
      await tx.libraryCopy.update({ where: { id: input.id }, data: { status: input.status, withdrawnReason, version: { increment: 1 } } });
      await audit(tx, actorOf(ctx), { action: input.status === "WITHDRAWN" ? "library.copy.withdraw" : "library.copy.reinstate", entityType: "LibraryCopy", entityId: input.id, before: { status: locked.status }, after: { status: input.status, reason: withdrawnReason } });
    });
  } catch (e) {
    busy(e);
  }
}

// ─── Legacy catalogue import (O14) ────────────────────────────────────────────────────────────────────────────────

export async function catalogueImportTemplate(ctx: AuthContext, format: "csv" | "xlsx") {
  assertLibraryManage(ctx);
  const example = [["(example — delete this row) The Sample Book", "A. Author", "Fiction", "", "", "", "2019", "English", "", "00001", "2019-06-30", "Purchase", "250"]];
  const body = format === "csv" ? new TextEncoder().encode(toCsv([...IMPORT_HEADER], example)) : await toXlsx("Catalogue", IMPORT_HEADER, example);
  return { body, fileName: `library-catalogue-template.${format}`, contentType: format === "csv" ? "text/csv; charset=utf-8" : "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" };
}

/** Everything the planner needs from the database, bounded by what the file mentions (≤ 500 rows). */
async function planAgainstDb(db: Tx | typeof prisma, rows: string[][], today: string): Promise<ImportPlan> {
  const header = (rows[0] ?? []).map((h) => h.trim().toLowerCase());
  const at = (name: string) => header.indexOf(name.toLowerCase());
  const pick = (name: string) => (at(name) < 0 ? [] : rows.slice(1).map((r) => (r[at(name)] ?? "").trim()).filter(Boolean));
  const isbns = pick("ISBN").map((v) => v.replace(/[\s-]/g, "").toUpperCase());
  const titleKeys = pick("Title").map(nameKeyOf);
  const accessions = pick("Accession No").map((v) => v.normalize("NFKC").toUpperCase().replace(/\s+/g, ""));
  const [categories, books, taken] = await Promise.all([
    db.libraryCategory.findMany({ select: { id: true, nameKey: true, isActive: true }, take: 300 }),
    db.libraryBook.findMany({ where: { deletedAt: null, OR: [{ isbn: { in: isbns } }, { titleKey: { in: titleKeys } }] }, select: { id: true, isbn: true, titleKey: true, authors: true }, take: 2000 }),
    db.libraryCopy.findMany({ where: { accessionNo: { in: accessions } }, select: { accessionNo: true }, take: 1000 }),
  ]);
  const plan = planCatalogueImport(rows, {
    categories,
    books: books.map((b) => ({ id: b.id, isbn: b.isbn, titleKey: b.titleKey, authorsKey: authorsKeyOf(b.authors) })),
    takenAccessions: new Set(taken.map((t) => t.accessionNo)),
    today,
  });
  // The LEGACY_SEQ_MAX rule as a row problem in the preview too (reserveLegacyTx refuses it again at confirm).
  const s = await readLibraryNumberingTx(db);
  const format = s.accessionFormat ?? DEFAULT_ACCESSION_FORMAT;
  if (!accessionFormatProblem(format)) {
    for (const c of plan.copies) {
      if (c.accessionNo && (accessionSeqOf(c.accessionNo, format, s.shortCode) ?? 0) > LEGACY_SEQ_MAX) {
        plan.problems.push({ row: c.row, message: `This accession number looks like one the ERP generates, with a serial above ${LEGACY_SEQ_MAX.toLocaleString("en-IN")}. Check it for a typo.` });
      }
    }
    plan.problems.sort((a, b) => a.row - b.row);
  }
  return plan;
}

/** Upload → preview. Writes nothing (the file is parsed in memory and not stored). */
export async function previewCatalogueImport(ctx: AuthContext, file: { bytes: Uint8Array; fileName: string }) {
  assertLibraryManage(ctx);
  const { format, rows } = await readTable(file.bytes, file.fileName);
  const plan = await planAgainstDb(prisma, rows, todayInTimeZone(await getSchoolTimezone()));
  return { format, plan, canConfirm: plan.fileProblem === null && plan.problems.length === 0 && plan.copies.length > 0 };
}

/**
 * Confirm: the same file again, re-planned INSIDE the transaction against the database as it is now (nothing from the
 * preview page is trusted). All rows or none; refused if any row has a problem.
 */
export async function confirmCatalogueImport(ctx: AuthContext, file: { bytes: Uint8Array; fileName: string }) {
  assertLibraryManage(ctx);
  const { rows } = await readTable(file.bytes, file.fileName);
  const today = todayInTimeZone(await getSchoolTimezone());
  try {
    return await prisma.$transaction(
      async (tx) => {
        await setLockTimeout(tx);
        // One import at a time (two uploads of the same file must not both create the books).
        await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtext('school_erp.library.catalogue_import'))`;
        const plan = await planAgainstDb(tx, rows, today);
        if (plan.fileProblem) throw new ValidationError(plan.fileProblem);
        if (plan.problems.length) throw new ConflictError(`The file has ${plan.problems.length} problem row(s) now. Check the file again.`);
        const categoryIds = [...new Set(plan.books.map((b) => b.categoryId))].sort();
        for (const id of categoryIds) await assertCategoryUsable(tx, id, null);
        const num = await numberingTx(tx);
        const legacy = plan.copies.flatMap((c) => (c.accessionNo ? [c.accessionNo] : []));
        if (legacy.length) await reserveLegacyTx(tx, num, legacy);
        const generated = await generateAccessionsTx(tx, num, plan.copies.length - legacy.length);
        const bookIds = new Map<string, string>();
        for (const b of plan.books) {
          if (b.existingId) {
            await lockBookTx(tx, b.existingId);
            bookIds.set(b.key, b.existingId);
            continue;
          }
          const { key: _key, existingId: _e, ...data } = b;
          const created = await tx.libraryBook.create({ data: { ...data, titleKey: nameKeyOf(data.title) }, select: { id: true } });
          bookIds.set(b.key, created.id);
        }
        let g = 0;
        const data = plan.copies.map((c) => ({
          bookId: bookIds.get(c.bookKey)!,
          accessionNo: c.accessionNo ?? generated[g++]!,
          acquiredOn: c.acquiredOn ? new Date(c.acquiredOn) : null,
          source: c.source,
          price: c.price,
        }));
        await tx.libraryCopy.createMany({ data });
        await audit(tx, actorOf(ctx), {
          action: "library.catalogue.import",
          entityType: "LibraryCatalogue",
          entityId: "import",
          after: { rows: plan.counts.rows, newBooks: plan.counts.newBooks, existingBooks: plan.counts.existingBooks, copies: data.length, generated: generated.length, legacy: legacy.length },
        });
        return { ...plan.counts, accessionFrom: generated[0] ?? null, accessionTo: generated.at(-1) ?? null };
      },
      { timeout: 30_000 },
    );
  } catch (e) {
    return busy(e);
  }
}
