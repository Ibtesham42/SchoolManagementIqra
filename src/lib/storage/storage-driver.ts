import { randomToken } from "@/lib/crypto";

/**
 * Storage provider abstraction (ADR-018). Drivers store opaque bytes under opaque keys; encryption
 * and authorization happen above this layer (modules/files), so every provider only ever sees
 * ciphertext for private files. Add an S3-compatible driver by implementing this interface.
 */
export interface StorageDriver {
  readonly name: "local" | "memory" | "s3" | "vercel-blob";
  put(key: string, bytes: Uint8Array): Promise<void>;
  get(key: string): Promise<Buffer>;
  delete(key: string): Promise<void>;
  exists(key: string): Promise<boolean>;
  /**
   * S-15 orphan reconciliation (KI-067): every PRIVATE key with its last-modified time, at most `limit` entries
   * (oldest folders first). Only names matching the strict key pattern are returned — temp files and anything
   * else in the folder are ignored, never reported as keys.
   */
  listPrivate(limit: number): Promise<{ key: string; modifiedAt: Date }[]>;
}

/** Upper bound for one reconciliation listing (a school's private files fit comfortably). */
export const LIST_PRIVATE_MAX = 100_000;

export const KEY_PATTERN = /^(public|private)\/\d{4}\/\d{2}\/[A-Za-z0-9_-]{16,64}$/;

/** Random key, never derived from the user's file name: "<visibility>/<yyyy>/<mm>/<random>". */
export function newStorageKey(visibility: "PUBLIC" | "PRIVATE", now = new Date()): string {
  const yyyy = now.getUTCFullYear();
  const mm = String(now.getUTCMonth() + 1).padStart(2, "0");
  return `${visibility.toLowerCase()}/${yyyy}/${mm}/${randomToken(24)}`;
}

export const isPrivateKey = (key: string) => key.startsWith("private/") && KEY_PATTERN.test(key);

export function assertValidKey(key: string): void {
  if (!KEY_PATTERN.test(key)) throw new Error("Invalid storage key");
}
