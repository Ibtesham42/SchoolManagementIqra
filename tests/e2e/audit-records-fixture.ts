import { randomBytes } from "node:crypto";
import type { EnrolledChild } from "./portal-fixture";
import type { Db } from "./run-cleanup";
import type { LedgerBuilder } from "./run-ledger";

/**
 * KI-140 UI audit: one record for each detail page that Test has no row for (admissions, fees, notices, enquiries, events,
 * certificates, school documents, website content, assistant knowledge). Synthetic; every id is run-scoped and in the run
 * ledger, and run-cleanup.ts removes them. Website rows are drafts, so nothing appears on the public site. The invoice is
 * an opening balance: it takes no installment, which transport.spec needs un-invoiced. No sequence number is used up.
 */
export async function createAuditRecords(db: Db, ledger: LedgerBuilder, args: { child: EnrolledChild; studentId: string; createdById: string }): Promise<void> {
  const tag = randomBytes(3).toString("hex").toUpperCase();
  const slug = `e2e-audit-${tag.toLowerCase()}`;
  const { sessionId, classId } = args.child;
  const by = args.createdById;
  const file = async (visibility: "PUBLIC" | "PRIVATE", purpose: string, owner: { type: string; id: string } | null) => {
    const id = ledger.id("stored_file");
    // Metadata only: no page of the audit downloads the file.
    await db.query(
      `INSERT INTO stored_file (id, visibility, provider, storage_key, original_name, mime_type, size_bytes, sha256, encrypted, key_version, uploaded_by_id, purpose, owner_type, owner_id)
       VALUES ($1, $2, 'local', $3, 'e2e-audit.pdf', 'application/pdf', 10, $4, $5, $6, $7, $8, $9, $10)`,
      [id, visibility, `e2e-audit/${id}`, "0".repeat(64), visibility === "PRIVATE", visibility === "PRIVATE" ? 1 : null, by, purpose, owner?.type ?? null, owner?.id ?? null],
    );
    return id;
  };

  await db.query(
    `INSERT INTO admission_application (id, academic_session_id, class_id, status, first_name, full_name, full_name_normalized, dob, gender, created_by_id, updated_at)
     VALUES ($1, $2, $3, 'DRAFT', 'E2E', $4::text, lower($4::text), DATE '2024-05-06', 'FEMALE', $5, now())`,
    [ledger.id("admission_application"), sessionId, classId, `E2E Applicant ${tag}`, by],
  );
  await db.query(
    `INSERT INTO admission_enquiry (id, guardian_name, phone, child_name, class_sought, message, updated_at) VALUES ($1, $2, '0000000000', $3, 'Class 1', 'Synthetic e2e enquiry.', now())`,
    [ledger.id("admission_enquiry"), `E2E Audit Guardian ${tag}`, `E2E Audit Child ${tag}`],
  );

  const [category, invoice, item, receipt] = [ledger.id("fee_category"), ledger.id("fee_invoice"), ledger.id("fee_invoice_item"), ledger.id("fee_payment")];
  const invoiceNo = `E2E-INV-${tag}`;
  await db.query(`INSERT INTO fee_category (id, code, name, name_key, kind, updated_at) VALUES ($1, $2, $3::text, lower($3::text), 'OPENING_BALANCE', now())`, [category, `E2E${tag}`, `E2E Audit Balance ${tag}`]);
  await db.query(
    `INSERT INTO fee_invoice (id, invoice_no, student_id, academic_session_id, kind, due_on, subtotal, total, issued_by_id, updated_at) VALUES ($1, $2, $3, $4, 'OPENING_BALANCE', DATE '2030-06-01', 100, 100, $5, now())`,
    [invoice, invoiceNo, args.studentId, sessionId, by],
  );
  await db.query(`INSERT INTO fee_invoice_item (id, invoice_id, category_id, kind, description, amount) VALUES ($1, $2, $3, 'OPENING_BALANCE', 'E2E opening balance', 100)`, [item, invoice, category]);
  await db.query(
    `INSERT INTO fee_payment (id, receipt_no, student_id, amount, method, paid_on, idempotency_key, collected_by_id, receipt_snapshot, updated_at) VALUES ($1, $2, $3, 50, 'CASH', current_date, $4, $5, $6, now())`,
    [
      receipt, `E2E-RCT-${tag}`, args.studentId, `e2e-audit-${receipt}`, by,
      JSON.stringify({ school: "Demo Public School", student: { name: "Asha E2E", studentCode: `E2E-${tag}`, className: "E2E", sectionCode: "A" }, method: "CASH", lines: [{ invoiceNo, session: "E2E", installment: "Opening balance", description: "E2E opening balance", amount: "50.00" }], amountInWords: "Rupees Fifty Only", collectedBy: "E2E Audit Admin" }),
    ],
  );

  const notice = (status: "PUBLISHED" | "DRAFT") =>
    db.query(
      `INSERT INTO notice (id, academic_session_id, title, body, audience, scope, status, publish_at, expires_at, published_at, created_by_id, updated_at)
       VALUES ($1, $2, $3, 'Synthetic e2e notice.', 'ALL', 'SCHOOL', $4::text::"NoticeStatus", CASE WHEN $4::text = 'PUBLISHED' THEN now() - interval '1 minute' END, now() + interval '1 day', CASE WHEN $4::text = 'PUBLISHED' THEN now() END, $5, now())`,
      [ledger.id("notice"), sessionId, `E2E Audit Notice ${tag} ${status}`, status, by],
    );
  await notice("PUBLISHED"); // live, so staff and parents can open it
  await notice("DRAFT"); // the edit page takes drafts only

  await db.query(`INSERT INTO school_event (id, academic_session_id, title, kind, starts_on, ends_on, updated_at) VALUES ($1, $2, $3, 'MEETING', DATE '2030-08-01', DATE '2030-08-01', now())`, [ledger.id("school_event"), sessionId, `E2E Audit Event ${tag}`]);
  await db.query(`INSERT INTO certificate (id, type, student_id, academic_session_id, fields, prepared_by_id, updated_at) VALUES ($1, 'BONAFIDE', $2, $3, '{"purpose": "E2E audit"}', $4, now())`, [ledger.id("certificate"), args.studentId, sessionId, by]);

  const doc = ledger.id("school_document");
  await db.query(`INSERT INTO school_document (id, category, title, file_id, updated_at) VALUES ($1, 'POLICY', $2, $3, now())`, [doc, `E2E Audit Policy ${tag}`, await file("PRIVATE", "schooldoc.file", { type: "SchoolDocument", id: doc })]);

  const page = ledger.id("cms_page");
  await db.query(`INSERT INTO cms_page (id, slug, title, created_by_id, updated_at) VALUES ($1, $2, $3, $4, now())`, [page, slug, `E2E Audit Page ${tag}`, by]);
  await db.query(`INSERT INTO cms_section (id, page_id, type, sort_order, content, updated_at) VALUES ($1, $2, 'rich_text', 0, '{"heading": "E2E", "body": "Synthetic e2e text."}', now())`, [ledger.id("cms_section"), page]);
  await db.query(`INSERT INTO cms_post (id, kind, slug, title, body, created_by_id, updated_at) VALUES ($1, 'NEWS', $2, $3, 'Synthetic e2e text.', $4, now())`, [ledger.id("cms_post"), slug, `E2E Audit Post ${tag}`, by]);
  await db.query(`INSERT INTO cms_gallery_album (id, slug, title, created_by_id, updated_at) VALUES ($1, $2, $3, $4, now())`, [ledger.id("cms_gallery_album"), slug, `E2E Audit Album ${tag}`, by]);
  await db.query(`INSERT INTO cms_download (id, title, file_id, created_by_id, updated_at) VALUES ($1, $2, $3, $4, now())`, [ledger.id("cms_download"), `E2E Audit Download ${tag}`, await file("PUBLIC", "cms.download", null), by]);

  await db.query(`INSERT INTO assistant_knowledge (id, title, body, updated_at) VALUES ($1, $2, 'Synthetic e2e text.', now())`, [ledger.id("assistant_knowledge"), `E2E Audit Knowledge ${tag}`]);
}
