import { randomBytes } from "node:crypto";

const ALPHABET = "0123456789abcdefghijklmnopqrstuvwxyz";

/**
 * A primary key generated in the app, the same shape as Prisma's cuid(2) default (a lower-case letter + 23 base-36
 * characters, ~119 random bits). For bulk inserts (`createMany`) whose rows must be linked to each other in the same
 * transaction without relying on the order of RETURNING rows (Phase 7F imports).
 */
export function newRowId(): string {
  const bytes = randomBytes(23);
  let out = ALPHABET[10 + (randomBytes(1)[0]! % 26)]!;
  for (const b of bytes) out += ALPHABET[b % 36]!;
  return out;
}
