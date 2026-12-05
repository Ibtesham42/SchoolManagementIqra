import { deflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { extractTextRuns, pageText } from "../pdf-text";

/**
 * KI-109: the test PDF reader must follow the PDF's structure (xref → page tree → /Contents, /Length), not scan
 * for "\nendstream". A compressed page stream whose last byte is CR (0x0D) was cut one byte short by the old
 * scan, failed to inflate and was skipped silently — the page read as empty text.
 */

/** A minimal one-page-per-content PDF with a classic xref table, in the shape react-pdf / pdfkit writes. */
function buildPdf(pageContents: Buffer[]): Buffer {
  const objects: Buffer[] = [];
  const pageRefs: string[] = [];
  // 1 = catalog, 2 = pages; pages and their content streams follow.
  let next = 3;
  const bodies = new Map<number, Buffer>();
  for (const data of pageContents) {
    const pageNum = next++;
    const contentNum = next++;
    pageRefs.push(`${pageNum} 0 R`);
    bodies.set(pageNum, Buffer.from(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents ${contentNum} 0 R >>`, "latin1"));
    bodies.set(
      contentNum,
      Buffer.concat([Buffer.from(`<< /Length ${data.length} /Filter /FlateDecode >>\nstream\n`, "latin1"), data, Buffer.from("\nendstream", "latin1")]),
    );
  }
  bodies.set(1, Buffer.from("<< /Type /Catalog /Pages 2 0 R >>", "latin1"));
  bodies.set(2, Buffer.from(`<< /Type /Pages /Count ${pageRefs.length} /Kids [${pageRefs.join(" ")}] >>`, "latin1"));

  const offsets: number[] = [];
  let size = 0;
  const push = (b: Buffer) => {
    objects.push(b);
    size += b.length;
  };
  push(Buffer.from("%PDF-1.3\n", "latin1"));
  for (let n = 1; n < next; n++) {
    offsets[n] = size;
    push(Buffer.concat([Buffer.from(`${n} 0 obj\n`, "latin1"), bodies.get(n)!, Buffer.from("\nendobj\n", "latin1")]));
  }
  const xrefAt = size;
  const rows = ["0000000000 65535 f \n", ...offsets.slice(1).map((o) => `${String(o).padStart(10, "0")} 00000 n \n`)];
  push(Buffer.from(`xref\n0 ${next}\n${rows.join("")}trailer\n<<\n/Size ${next}\n/Root 1 0 R\n>>\nstartxref\n${xrefAt}\n%%EOF\n`, "latin1"));
  return Buffer.concat(objects);
}

const content = (text: string) => `BT /F1 12 Tf 1 0 0 1 72 720 Tm (${text}) Tj ET`;

/** Deflated content whose last byte is CR — the exact shape the old reader truncated. */
function deflatedEndingInCr(): { data: Buffer; text: string } {
  // zlib's last byte is the low byte of the Adler-32 byte sum; padding with an odd byte value walks it through
  // every residue mod 256, so a CR-ending sample turns up within 256 tries.
  for (let i = 0; i < 1_024; i++) {
    const text = `RECEIPT ${"y".repeat(i)}`;
    const data = deflateSync(Buffer.from(content(text), "latin1"));
    if (data[data.length - 1] === 0x0d) return { data, text };
  }
  throw new Error("no CR-ending sample found");
}

describe("tests/pdf-text reader (KI-109)", () => {
  it("reads a page whose compressed stream ends in a CR byte", () => {
    const { data, text } = deflatedEndingInCr();
    expect(pageText(extractTextRuns(buildPdf([data])), 1)).toBe(text);
  });

  it("numbers pages by the page tree, so page 2 is page 2", () => {
    const pdf = buildPdf([deflateSync(Buffer.from(content("FIRST"), "latin1")), deflateSync(Buffer.from(content("SECOND"), "latin1"))]);
    const runs = extractTextRuns(pdf);
    expect(pageText(runs, 1)).toBe("FIRST");
    expect(pageText(runs, 2)).toBe("SECOND");
    expect(runs[0]).toMatchObject({ x: 72, y: 720, fontSize: 12 });
  });

  it("fails loudly on a PDF it can't follow instead of returning no text", () => {
    expect(() => extractTextRuns(Buffer.from("%PDF-1.3\nnot a real pdf", "latin1"))).toThrow(/startxref/);
  });
});
