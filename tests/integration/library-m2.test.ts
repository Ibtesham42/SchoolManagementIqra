import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { integrationEnabled } from "../test-scope";
import { counterStep, protectedCleanup, superAdminLocked } from "./run-cleanup";
import { ledgerClosureSteps } from "./run-closure";
import { prismaRunner, RunLedger } from "./run-ledger";

/**
 * Phase 7B-M2 — the library catalogue against real Postgres (Test branch only, behind the S-05 guard): categories (L1),
 * books, copies, accession numbers from the sequence and legacy numbers kept verbatim (O14, ensureSequenceAtLeast),
 * concurrent numbering, the legacy import (preview writes nothing; confirm all-or-nothing), RBAC refusals (existing
 * permissions only; portal never). Synthetic data; removed in afterAll and the accession counter put back
 * (audit rows stay — append-only).
 */
const enabled = integrationEnabled();

const load = async () => ({
  ...(await import("@/lib/db")),
  ...(await import("@/lib/auth/session")),
  ...(await import("@/lib/errors")),
  ...(await import("@/lib/import/tabular")),
  ...(await import("@/modules/identity/super-admin-guard")),
  ...(await import("@/modules/library/catalogue.service")),
  ...(await import("@/modules/library/catalogue-import.rules")),
});
const m = enabled ? await load() : (null as unknown as Awaited<ReturnType<typeof load>>);

describe.skipIf(!enabled)("Library 7B-M2 catalogue (integration)", () => {
  const run = `lb${Date.now().toString(36)}`;
  /** Exact ids this run created (owner rule 2026-12-16): afterAll deletes only these and rows found through them. */
  let ledger: RunLedger | undefined;
  /** Records a row this run created and returns it. */
  const own = <T extends { id: string } | null | undefined>(table: string, row: T): T => {
    ledger!.record(table, row?.id);
    return row;
  };
  const tag = Math.random().toString(36).slice(2, 6).toUpperCase().replace(/[^A-Z0-9]/g, "Q");
  type Ctx = NonNullable<Awaited<ReturnType<typeof m.validateSessionToken>>>;
  let librarian: Ctx, teacher: Ctx, accountant: Ctx;
  const categoryIds: string[] = [];
  const bookIds: string[] = [];
  const KEY = "library_accession:all";
  let counterBefore: number | null = null;
  const book = (title: string, categoryId: string, extra: Partial<Parameters<typeof m.createBook>[1]> = {}) => ({
    title: `${title} ${run}`, authors: "Synthetic Author", publisher: null, edition: null, publishedYear: null, isbn: null, language: null, callNo: null, categoryId, ...extra,
  });
  const copies = (bookId: string, extra: Record<string, unknown>) => ({ bookId, acquiredOn: null, source: "PURCHASE" as const, price: null, count: undefined, accessionNos: undefined, numbers: [] as string[], ...extra }) as Parameters<typeof m.addCopies>[1];

  async function ctxFor(userId: string): Promise<Ctx> {
    const { token } = await m.createSession(userId, { long: false });
    return (await m.validateSessionToken(token))!;
  }
  async function user(suffix: string, roleKey: string) {
    const role = await m.prisma.role.findUniqueOrThrow({ where: { key: roleKey } });
    return own("user", await m.prisma.user.create({ data: { username: `${run}-${suffix}`, displayName: `Synthetic ${suffix}`, passwordHash: "x", roles: { create: { roleId: role.id } } } }));
  }
  async function category(name: string) {
    const c = own("library_category", await m.createCategory(librarian, { name: `${name} ${run}` }));
    categoryIds.push(c.id);
    return c.id;
  }
  const versionOf = async (model: "libraryCategory" | "libraryBook" | "libraryCopy", id: string) =>
    ((await (m.prisma[model] as unknown as { findUniqueOrThrow: (a: unknown) => Promise<{ version: number }> }).findUniqueOrThrow({ where: { id }, select: { version: true } })).version);

  beforeAll(async () => {
    await (await import("./catalog-setup")).ensureCatalog();
    ledger = await RunLedger.begin(prismaRunner(m.prisma), run, "library-m2");
    const [lib, teach, acc] = await Promise.all([user("lib", "LIBRARIAN"), user("teach", "TEACHER"), user("acc", "ACCOUNTANT")]);
    [librarian, teacher, accountant] = await Promise.all([lib, teach, acc].map((u) => ctxFor(u.id)));
    counterBefore = (await m.prisma.sequenceCounter.findUnique({ where: { key: KEY }, select: { value: true } }))?.value ?? null;
  }, 180_000);

  afterAll(async () => {
    const { prisma } = m;
    if (!prisma) return;
    try {
      // The shared accession counter: a counter this run created (absent before) is removed by its exact key; one that
      // existed goes back to the value read in beforeAll (as before this remediation).
      if (counterBefore !== null) await prisma.sequenceCounter.update({ where: { key: KEY }, data: { value: counterBefore } });
      if (!ledger) return; // beforeAll failed before anything was created
      const db = prismaRunner(prisma);
      // Exact ids only: the ledger's rows (users, categories, books) and the rows that hang off them (copies, imported books
      // of the run's categories). The run's users go under the Super Admin guard lock, as before.
      const created = counterBefore === null ? await counterStep(db, [KEY]) : null;
      const plan = await ledgerClosureSteps(db, ledger, { locked: superAdminLocked(prisma, m.lockSuperAdminGuard) });
      await protectedCleanup(db, ledger, created ? [...plan.steps, created] : plan.steps);
    } finally {
      // No disconnect here: the next describe block in this file still uses the client.
    }
  }, 120_000);

  it("RBAC: readers read but can't write; roles without library permissions and portal accounts are refused", async () => {
    const cat = await category("Fiction");
    await expect(m.createCategory(teacher, { name: `Nope ${run}` })).rejects.toBeInstanceOf(m.ForbiddenError); // library.read only
    await expect(m.listCategories(teacher)).resolves.toBeInstanceOf(Array);
    await expect(m.listCategories(accountant)).rejects.toBeInstanceOf(m.ForbiddenError); // no library permission
    await expect(m.createBook(accountant, book("X", cat))).rejects.toBeInstanceOf(m.ForbiddenError);
    await expect(m.listBooks({ ...librarian, portal: {} } as unknown as Ctx, { q: "", category: "", page: 1 })).rejects.toBeInstanceOf(m.ForbiddenError);
    await expect(m.catalogueImportTemplate(teacher, "csv")).rejects.toBeInstanceOf(m.ForbiddenError);
  });

  it("categories (L1): unique names ignoring case and spacing; rename; deactivate keeps books but refuses new ones; never deleted", async () => {
    const cat = await category("Reference");
    await expect(m.createCategory(librarian, { name: `  REFERENCE   ${run}`.replace(run, run.toUpperCase()) })).rejects.toBeInstanceOf(m.ValidationError);
    const b = own("library_book", await m.createBook(librarian, book("Atlas", cat)));
    bookIds.push(b.id);
    await m.setCategoryActive(librarian, { id: cat, version: await versionOf("libraryCategory", cat), active: false });
    await expect(m.createBook(librarian, book("Atlas 2", cat))).rejects.toThrow(/no longer in use/);
    // The book keeps its (now inactive) category while other details change…
    await m.updateBook(librarian, { id: b.id, version: await versionOf("libraryBook", b.id), ...book("Atlas", cat), title: `World Atlas ${run}` });
    // …but can't be moved to an inactive one.
    const other = await category("Old stock");
    await m.setCategoryActive(librarian, { id: other, version: await versionOf("libraryCategory", other), active: false });
    await expect(m.updateBook(librarian, { id: b.id, version: await versionOf("libraryBook", b.id), ...book("Atlas", other) })).rejects.toThrow(/no longer in use/);
    // Stale version → conflict.
    await expect(m.renameCategory(librarian, { id: cat, version: 1, name: `Ref ${run}` })).rejects.toBeInstanceOf(m.ConflictError);
    await m.renameCategory(librarian, { id: cat, version: await versionOf("libraryCategory", cat), name: `Reference books ${run}` });
    await expect(m.prisma.libraryCategory.delete({ where: { id: cat } })).rejects.toThrow(); // RESTRICT: a book uses it
    const audit = await m.prisma.auditLog.findMany({ where: { entityId: cat }, select: { action: true } });
    expect(audit.map((a) => a.action)).toEqual(expect.arrayContaining(["library.category.create", "library.category.deactivate", "library.category.rename"]));
  });

  it("accession numbers (O14): from the sequence; legacy numbers verbatim; the counter moves past imported numbers; no duplicates", async () => {
    const cat = await category("Science");
    const b = own("library_book", await m.createBook(librarian, book("Physics", cat, { isbn: "9780306406157" })));
    bookIds.push(b.id);
    const auto = await m.addCopies(librarian, copies(b.id, { accession: "AUTO", count: 2 }));
    expect(auto.accessionNos).toHaveLength(2);
    expect(auto.accessionNos.every((a) => /^\d{5,}$/.test(a))).toBe(true);
    const next = Number(auto.accessionNos[1]) + 40;
    const legacyHigh = String(next).padStart(5, "0");
    const legacy = await m.addCopies(librarian, copies(b.id, { accession: "MANUAL", numbers: [`R${tag}/12`, legacyHigh] }));
    expect(legacy.accessionNos).toEqual([`R${tag}/12`, legacyHigh]);
    const after = await m.addCopies(librarian, copies(b.id, { accession: "AUTO", count: 1 }));
    expect(Number(after.accessionNos[0])).toBe(next + 1); // skipped past the imported number
    await expect(m.addCopies(librarian, copies(b.id, { accession: "MANUAL", numbers: [`R${tag}/12`] }))).rejects.toThrow(/Already in the catalogue/);
    // Two desks numbering at once never get the same number.
    const [x, y] = await Promise.all([m.addCopies(librarian, copies(b.id, { accession: "AUTO", count: 3 })), m.addCopies(librarian, copies(b.id, { accession: "AUTO", count: 3 }))]);
    expect(new Set([...x.accessionNos, ...y.accessionNos]).size).toBe(6);
    const listed = await m.getBook(teacher, b.id);
    expect(listed.copies).toHaveLength(11);
    expect(Object.keys(listed.copies[0]!).sort()).toEqual(["accessionNo", "acquiredOn", "id", "price", "source", "status", "version", "withdrawnReason"]); // no borrower fields
    // Search by accession number and ISBN.
    expect((await m.listBooks(teacher, { q: `r${tag}/12`, category: "", page: 1 })).rows.map((r) => r.id)).toEqual([b.id]);
    expect((await m.listBooks(teacher, { q: "978-0-306-40615-7", category: cat, page: 1 })).rows.map((r) => r.id)).toEqual([b.id]);
  });

  it("copies: withdraw needs a reason and keeps it; reinstate; a book with live copies can't be removed", async () => {
    const cat = await category("History");
    const b = own("library_book", await m.createBook(librarian, book("Ancient", cat)));
    bookIds.push(b.id);
    await m.addCopies(librarian, copies(b.id, { accession: "MANUAL", numbers: [`H${tag}/1`] }));
    const copy = (await m.getBook(librarian, b.id)).copies[0]!;
    await expect(m.removeBook(librarian, { id: b.id, version: await versionOf("libraryBook", b.id) })).rejects.toThrow(/Withdraw them first/);
    await m.updateCopy(librarian, { id: copy.id, version: copy.version, acquiredOn: "2019-06-30", source: "DONATION", price: "249.50" });
    await m.setCopyStatus(librarian, { id: copy.id, version: await versionOf("libraryCopy", copy.id), status: "WITHDRAWN", reason: "Torn beyond repair" });
    const withdrawn = (await m.getBook(librarian, b.id)).copies[0]!;
    expect(withdrawn).toMatchObject({ status: "WITHDRAWN", withdrawnReason: "Torn beyond repair", price: "249.50", source: "DONATION" });
    // The database refuses a WITHDRAWN copy without a reason (CHECK library_copy_withdrawn).
    await expect(m.prisma.libraryCopy.update({ where: { id: copy.id }, data: { withdrawnReason: null } })).rejects.toThrow();
    await m.setCopyStatus(librarian, { id: copy.id, version: withdrawn.version, status: "AVAILABLE", reason: null });
    expect((await m.getBook(librarian, b.id)).copies[0]).toMatchObject({ status: "AVAILABLE", withdrawnReason: null });
    await m.setCopyStatus(librarian, { id: copy.id, version: await versionOf("libraryCopy", copy.id), status: "WITHDRAWN", reason: "Duplicate" });
    await m.removeBook(librarian, { id: b.id, version: await versionOf("libraryBook", b.id) });
    await expect(m.getBook(librarian, b.id)).rejects.toBeInstanceOf(m.NotFoundError);
  });

  it("legacy import: preview writes nothing; confirm is all-or-nothing, groups copies, matches existing books", async () => {
    const cat = await category("Novels");
    const name = `Novels ${run}`;
    const existing = own("library_book", await m.createBook(librarian, book("Old Favourite", cat, { isbn: "0306406152" })));
    bookIds.push(existing.id);
    const H = [...m.IMPORT_HEADER];
    const row = (o: Partial<Record<(typeof m.IMPORT_HEADER)[number], string>>) => H.map((h) => o[h] ?? "");
    const table = [
      H,
      row({ Title: `New Story ${run}`, Authors: "Synthetic Writer", Category: name, "Accession No": `N${tag}/1`, Source: "Donation", Price: "150" }),
      row({ Title: `new story ${run}`, Authors: "synthetic writer", Category: name.toUpperCase(), "Accession No": `N${tag}/2` }),
      row({ Title: "Old Favourite", Authors: "Synthetic Author", Category: name, ISBN: "0-306-40615-2" }),
    ];
    const file = async (rows: string[][]) => ({ bytes: await m.toXlsx("Catalogue", rows[0]!, rows.slice(1)), fileName: "catalogue.xlsx" });
    const copiesBefore = await m.prisma.libraryCopy.count();
    const preview = await m.previewCatalogueImport(librarian, await file(table));
    expect(preview.canConfirm).toBe(true);
    expect(preview.plan.counts).toEqual({ rows: 3, newBooks: 1, existingBooks: 1, copies: 3, generated: 1 });
    expect(await m.prisma.libraryCopy.count()).toBe(copiesBefore); // nothing written

    // A bad row refuses the whole file.
    const bad = await file([...table, row({ Title: "X", Authors: "Y", Category: "No such category" })]);
    await expect(m.confirmCatalogueImport(librarian, bad)).rejects.toBeInstanceOf(m.ConflictError);
    expect(await m.prisma.libraryCopy.count()).toBe(copiesBefore);

    const done = await m.confirmCatalogueImport(librarian, await file(table));
    expect(done).toMatchObject({ newBooks: 1, existingBooks: 1, copies: 3, generated: 1 });
    const created = await m.prisma.libraryBook.findMany({ where: { titleKey: `new story ${run}`.toLowerCase() }, select: { id: true, copies: { select: { accessionNo: true, source: true, price: true } } } });
    bookIds.push(...created.map((c) => c.id));
    expect(created).toHaveLength(1);
    expect(created[0]!.copies.map((c) => c.accessionNo).sort()).toEqual([`N${tag}/1`, `N${tag}/2`]);
    expect((await m.getBook(librarian, existing.id)).copies).toHaveLength(1);
    // Importing the same file again: the legacy numbers are now taken → refused, nothing written.
    await expect(m.confirmCatalogueImport(librarian, await file(table))).rejects.toBeInstanceOf(m.ConflictError);
    expect(await m.prisma.libraryCopy.count()).toBe(copiesBefore + 3);
    const audit = await m.prisma.auditLog.findFirst({ where: { action: "library.catalogue.import", actorId: librarian.userId }, select: { after: true } });
    expect(audit?.after).toMatchObject({ copies: 3, legacy: 2, generated: 1 });
    // A role without library.manage can't preview or import.
    await expect(m.previewCatalogueImport(teacher, await file(table))).rejects.toBeInstanceOf(m.ForbiddenError);
  });
});

describe.skipIf(!enabled)("Library 7B-M2 catalogue — writes, concurrency and the template (integration)", () => {
  const run = `lc${Date.now().toString(36)}`;
  /** Exact ids this run created (owner rule 2026-12-16): afterAll deletes only these and rows found through them. */
  let ledger: RunLedger | undefined;
  /** Records a row this run created and returns it. */
  const own = <T extends { id: string } | null | undefined>(table: string, row: T): T => {
    ledger!.record(table, row?.id);
    return row;
  };
  const tag = Math.random().toString(36).slice(2, 6).toUpperCase().replace(/[^A-Z0-9]/g, "Q");
  type Ctx = NonNullable<Awaited<ReturnType<typeof m.validateSessionToken>>>;
  let librarian: Ctx, teacher: Ctx;
  const categoryIds: string[] = [];
  const KEY = "library_accession:all";
  let counterBefore: number | null = null;

  async function ctxFor(roleKey: string, suffix: string): Promise<Ctx> {
    const role = await m.prisma.role.findUniqueOrThrow({ where: { key: roleKey } });
    const u = own("user", await m.prisma.user.create({ data: { username: `${run}-${suffix}`, displayName: `Synthetic ${suffix}`, passwordHash: "x", roles: { create: { roleId: role.id } } } }));
    const { token } = await m.createSession(u.id, { long: false });
    return (await m.validateSessionToken(token))!;
  }

  beforeAll(async () => {
    await (await import("./catalog-setup")).ensureCatalog();
    ledger = await RunLedger.begin(prismaRunner(m.prisma), run, "library-m2-writes");
    [librarian, teacher] = await Promise.all([ctxFor("LIBRARIAN", "lib"), ctxFor("TEACHER", "teach")]);
    counterBefore = (await m.prisma.sequenceCounter.findUnique({ where: { key: KEY }, select: { value: true } }))?.value ?? null;
  }, 180_000);

  afterAll(async () => {
    const { prisma } = m;
    if (!prisma) return;
    try {
      // The shared accession counter: a counter this run created (absent before) is removed by its exact key; one that
      // existed goes back to the value read in beforeAll (as before this remediation).
      if (counterBefore !== null) await prisma.sequenceCounter.update({ where: { key: KEY }, data: { value: counterBefore } });
      if (!ledger) return; // beforeAll failed before anything was created
      const db = prismaRunner(prisma);
      // Exact ids only: the ledger's rows (users, categories, books) and the rows that hang off them (copies, imported books
      // of the run's categories). The run's users go under the Super Admin guard lock, as before.
      const created = counterBefore === null ? await counterStep(db, [KEY]) : null;
      const plan = await ledgerClosureSteps(db, ledger, { locked: superAdminLocked(prisma, m.lockSuperAdminGuard) });
      await protectedCleanup(db, ledger, created ? [...plan.steps, created] : plan.steps);
    } finally {
      await prisma.$disconnect(); // last block in the file
    }
  }, 120_000);

  it("a library.read holder can't add, edit or withdraw copies, edit or remove books, or rename categories", async () => {
    const cat = own("library_category", await m.createCategory(librarian, { name: `Maths ${run}` }));
    categoryIds.push(cat.id);
    const b = own("library_book", await m.createBook(librarian, { title: `Algebra ${run}`, authors: "Synthetic", publisher: null, edition: null, publishedYear: null, isbn: null, language: null, callNo: null, categoryId: cat.id }));
    await m.addCopies(librarian, { bookId: b.id, accession: "MANUAL", numbers: [`M${tag}/1`], acquiredOn: null, source: "PURCHASE", price: null, count: undefined, accessionNos: undefined });
    const copy = (await m.getBook(teacher, b.id)).copies[0]!;
    const refused = [
      m.addCopies(teacher, { bookId: b.id, accession: "AUTO", count: 1, numbers: [], acquiredOn: null, source: "PURCHASE", price: null, accessionNos: undefined }),
      m.updateCopy(teacher, { id: copy.id, version: copy.version, acquiredOn: null, source: "OTHER", price: "1" }),
      m.setCopyStatus(teacher, { id: copy.id, version: copy.version, status: "WITHDRAWN", reason: "x" }),
      m.updateBook(teacher, { id: b.id, version: 1, title: "x", authors: "y", publisher: null, edition: null, publishedYear: null, isbn: null, language: null, callNo: null, categoryId: cat.id }),
      m.removeBook(teacher, { id: b.id, version: 1 }),
      m.renameCategory(teacher, { id: cat.id, version: 1, name: "x" }),
      m.setCategoryActive(teacher, { id: cat.id, version: 1, active: false }),
    ];
    for (const p of refused) await expect(p).rejects.toBeInstanceOf(m.ForbiddenError);
    // Nothing changed.
    expect((await m.getBook(librarian, b.id)).copies).toEqual([copy]);
    // A renamed category is shown on its books at once (no copied name).
    const v = (await m.prisma.libraryCategory.findUniqueOrThrow({ where: { id: cat.id }, select: { version: true } })).version;
    await m.renameCategory(librarian, { id: cat.id, version: v, name: `Mathematics ${run}` });
    expect((await m.getBook(teacher, b.id)).category.name).toBe(`Mathematics ${run}`);
    // A negative price is refused by the database too (CHECK library_copy_price).
    await expect(m.prisma.libraryCopy.update({ where: { id: copy.id }, data: { price: "-1" } })).rejects.toThrow();
  });

  it("two confirms of the same file at once: exactly one imports; the other is refused; nothing doubled", async () => {
    const cat = own("library_category", await m.createCategory(librarian, { name: `Poetry ${run}` }));
    categoryIds.push(cat.id);
    const H = [...m.IMPORT_HEADER];
    const row = (o: Partial<Record<(typeof m.IMPORT_HEADER)[number], string>>) => H.map((h) => o[h] ?? "");
    const rows = [H, row({ Title: `Verses ${run}`, Authors: "Synthetic Poet", Category: `Poetry ${run}`, "Accession No": `P${tag}/1` }), row({ Title: `Verses ${run}`, Authors: "Synthetic Poet", Category: `Poetry ${run}` })];
    const file = async () => ({ bytes: await m.toXlsx("Catalogue", rows[0]!, rows.slice(1)), fileName: "c.xlsx" });
    const results = await Promise.allSettled([m.confirmCatalogueImport(librarian, await file()), m.confirmCatalogueImport(librarian, await file())]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const failed = results.find((r) => r.status === "rejected") as PromiseRejectedResult;
    expect(failed.reason).toBeInstanceOf(m.ConflictError); // P…/1 is now taken (the second run waited for the first)
    const books = await m.prisma.libraryBook.findMany({ where: { categoryId: cat.id }, select: { _count: { select: { copies: true } } } });
    expect(books).toHaveLength(1);
    expect(books[0]!._count.copies).toBe(2);
  });

  it("the template has exactly the import columns and parses back", async () => {
    for (const format of ["csv", "xlsx"] as const) {
      const t = await m.catalogueImportTemplate(librarian, format);
      expect(t.fileName).toBe(`library-catalogue-template.${format}`);
      const { rows } = await m.readTable(t.body, t.fileName);
      expect(rows[0]).toEqual([...m.IMPORT_HEADER]);
      expect(rows).toHaveLength(2);
    }
  });
});
