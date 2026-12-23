import { assertValidKey, isPrivateKey, type StorageDriver } from "./storage-driver";

/**
 * Vercel Blob driver (ADR-062). The store must be PRIVATE: files are read only through the app's own authorized routes.
 * Private files arrive here already encrypted by the app (modules/files), so the store holds ciphertext.
 * Credentials come from the variables Vercel adds with the store; the package is loaded on first use only.
 */
const sdk = () => import("@vercel/blob");

export class VercelBlobDriver implements StorageDriver {
  readonly name = "vercel-blob" as const;

  async put(key: string, bytes: Uint8Array): Promise<void> {
    assertValidKey(key);
    const { put } = await sdk();
    // Keys are random per upload; an existing key means a bug — the store refuses it instead of replacing data.
    await put(key, Buffer.from(bytes), { access: "private", addRandomSuffix: false, allowOverwrite: false, contentType: "application/octet-stream" });
  }

  async get(key: string): Promise<Buffer> {
    assertValidKey(key);
    const { get } = await sdk();
    const found = await get(key, { access: "private", useCache: false });
    if (!found || !found.stream) throw new Error("Stored file not found");
    return Buffer.from(await new Response(found.stream).arrayBuffer());
  }

  async delete(key: string): Promise<void> {
    assertValidKey(key);
    const { del } = await sdk();
    await del(key); // deleting a missing file is not an error
  }

  async exists(key: string): Promise<boolean> {
    assertValidKey(key);
    const { BlobNotFoundError, head } = await sdk();
    try {
      await head(key);
      return true;
    } catch (e) {
      if (e instanceof BlobNotFoundError) return false;
      throw e; // an outage must not look like "no such file"
    }
  }

  async listPrivate(limit: number): Promise<{ key: string; modifiedAt: Date }[]> {
    const out: { key: string; modifiedAt: Date }[] = [];
    if (limit <= 0) return out;
    const { list } = await sdk();
    let cursor: string | undefined;
    do {
      const page = await list({ prefix: "private/", limit: 1000, cursor });
      for (const b of page.blobs) {
        if (!isPrivateKey(b.pathname)) continue;
        out.push({ key: b.pathname, modifiedAt: new Date(b.uploadedAt) });
        if (out.length >= limit) return out;
      }
      cursor = page.hasMore ? page.cursor : undefined;
    } while (cursor);
    return out;
  }
}
