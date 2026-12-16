import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * ADR-050: prepareIssuedDocument / recordIssuedDocumentTx do NOT check document.generate — the calling module authorizes.
 * So every caller is allowlisted here; a new caller needs its own review (KI-089 / KI-090 / KI-099 may join later).
 */
const ROOT = join(__dirname, "../../src");
const ALLOWED = [/^modules\/documents\/documents\.service\.ts$/, /^modules\/certificates\/[a-z-]+\.service\.ts$/];
const NAMES = /\b(prepareIssuedDocument|recordIssuedDocumentTx|discardIssuedDocument|revokeIssuedDocumentTx|issuedDocumentStateTx)\b/;

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) return n === "generated" ? [] : walk(p);
    return /\.(ts|tsx)$/.test(n) ? [p] : [];
  });
}

describe("issued-document path callers (ADR-050 allowlist)", () => {
  const users = walk(ROOT)
    .filter((f) => NAMES.test(readFileSync(f, "utf8")))
    .map((f) => relative(ROOT, f).replaceAll("\\", "/"));

  it("only documents.service and certificates/*.service use the unauthorized issuing path", () => {
    expect(users).toContain("modules/documents/documents.service.ts");
    expect(users.filter((u) => !ALLOWED.some((a) => a.test(u)))).toEqual([]);
  });

  it("issueDocument still authorizes document.generate before preparing", () => {
    const src = readFileSync(join(ROOT, "modules/documents/documents.service.ts"), "utf8");
    const body = src.slice(src.indexOf("export async function issueDocument("));
    expect(body.indexOf('authorize(ctx, "document.generate")')).toBeGreaterThan(-1);
    expect(body.indexOf('authorize(ctx, "document.generate")')).toBeLessThan(body.indexOf("prepareIssuedDocument("));
  });
});
