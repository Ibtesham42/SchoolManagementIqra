import type { Tx } from "@/lib/db";
import { ConflictError, NotFoundError } from "@/lib/errors";

/**
 * Phase 7B row locks (inside the caller's transaction). lock_timeout 5 s so a stuck writer fails fast (ServiceBusyError).
 * Lock order everywhere: category → book → copies (id order). The desk (M3) adds the borrower advisory lock first.
 */
export async function setLockTimeout(tx: Tx): Promise<void> {
  await tx.$queryRaw`SELECT set_config('lock_timeout', '5s', true) AS lock_timeout`;
}

const stale = (what: string) => new ConflictError(`Someone else changed this ${what}. Reload and try again.`);

export async function lockCategoryTx(tx: Tx, id: string, version?: number): Promise<{ id: string; isActive: boolean; version: number }> {
  await setLockTimeout(tx);
  const rows = await tx.$queryRaw<{ id: string; is_active: boolean; version: number }[]>`
    SELECT id, is_active, version FROM library_category WHERE id = ${id} FOR UPDATE`;
  if (!rows[0]) throw new NotFoundError("Category not found.");
  if (version !== undefined && rows[0].version !== version) throw stale("category");
  return { id: rows[0].id, isActive: rows[0].is_active, version: rows[0].version };
}

/** A category a book is being given: FOR SHARE so it can't be deactivated until this transaction ends. */
export async function shareCategoryTx(tx: Tx, id: string): Promise<{ id: string; isActive: boolean }> {
  await setLockTimeout(tx);
  const rows = await tx.$queryRaw<{ id: string; is_active: boolean }[]>`SELECT id, is_active FROM library_category WHERE id = ${id} FOR SHARE`;
  if (!rows[0]) throw new NotFoundError("Category not found.");
  return { id: rows[0].id, isActive: rows[0].is_active };
}

export async function lockBookTx(tx: Tx, id: string, version?: number): Promise<{ id: string; categoryId: string; version: number }> {
  await setLockTimeout(tx);
  const rows = await tx.$queryRaw<{ id: string; category_id: string; version: number }[]>`
    SELECT id, category_id, version FROM library_book WHERE id = ${id} AND deleted_at IS NULL FOR UPDATE`;
  if (!rows[0]) throw new NotFoundError("Book not found.");
  if (version !== undefined && rows[0].version !== version) throw stale("book");
  return { id: rows[0].id, categoryId: rows[0].category_id, version: rows[0].version };
}

export async function lockCopyTx(tx: Tx, id: string, version?: number): Promise<{ id: string; bookId: string; status: string; version: number }> {
  await setLockTimeout(tx);
  const rows = await tx.$queryRaw<{ id: string; book_id: string; status: string; version: number }[]>`
    SELECT c.id, c.book_id, c.status::text AS status, c.version FROM library_copy c JOIN library_book b ON b.id = c.book_id
     WHERE c.id = ${id} AND b.deleted_at IS NULL FOR UPDATE OF c`;
  if (!rows[0]) throw new NotFoundError("Copy not found.");
  // Review 7B-M3 (Info): after waiting on the copy lock Postgres re-checks only the copy row, so re-read the book in a
  // fresh statement — a book removed while we waited must not get its copy reinstated.
  const book = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM library_book WHERE id = ${rows[0].book_id} AND deleted_at IS NULL`;
  if (!book[0]) throw new NotFoundError("Copy not found.");
  if (version !== undefined && rows[0].version !== version) throw stale("copy");
  return { id: rows[0].id, bookId: rows[0].book_id, status: rows[0].status, version: rows[0].version };
}
