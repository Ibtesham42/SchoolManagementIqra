# KI-120 — deletion manifest (Test branch only) — FOR OWNER REVIEW, NOT EXECUTED

**Status: APPROVED by the owner and EXECUTED on Test on 2026-12-16** (`tests/integration/ki120-cleanup.test.ts`, one transaction, 207 rows, all pre-checks passed; post-run read-only dry run: 0 leftovers). The record list below is unchanged from the approved version.

## 0. How this was produced

- `tests/integration/ki120-dry-run.test.ts`, run only with `KI120_DRY_RUN=1` (never part of a normal integration run), inside ONE transaction opened with `SET TRANSACTION READ ONLY` — Postgres reported `transaction_read_only = on`, so it could not have written anything.
- Target: the S-05 global setup verified the allow-listed **Test** branch before the run; `npm run env:check` passed (Test fingerprint 62e44fc2). Development and Production were not connected.
- **Fresh dry run 2026-12-16 (after the Phase 7 e2e run):** the record scope, every foreign-key count, the checks and the creation times are **identical** to the first dry run earlier the same day. The only change is in the KEPT sequence counters (`cert_bonafide:all` 44 → 46, `cert_transfer:all` 2 → 3) — the approved e2e run issued and then removed its own Bonafide and TC; counters are never lowered and are not part of this manifest.
- The e2e journeys' own data was removed by their teardown as designed (leftover check 0 rows); none of it is in this manifest. The spec and fixture files are kept.

## 1. Scope

Exactly **one** leftover run of `certificates-m2`: run id `ctmxp18849`, fixture tag `AIR8`. **207 rows in 19 tables.**

## 2. Evidence that every record comes from that crashed run

| Evidence | Value |
|---|---|
| Run id `ctmxp18849` decodes (base-36 `Date.now()` in the test) to | 2026-12-15T18:25:44Z |
| Creation window of every row that has `created_at` | 2026-12-15T18:25:49Z → 2026-12-15T18:28:19Z (≈ 2.5 min after the run started) |
| Naming (from the test source `tests/integration/certificates-m2.test.ts`) | session `<run>-<year>` = `ctmxp18849-2594`; class `<TAG>C9` "`<run> nine`" = `AIR8C9` "ctmxp18849 nine"; section `AIR8C9-A`; students `<TAG>-CS-n` / `<TAG>-CA-n`; fee category `<TAG>TUI`; users `<run>-prin/vp/adm/teach/acc/sa/bare`; role `<RUN>_ISSUER`; certificate numbers `B<TAG>/`, `C<TAG>/`, `T<TAG>/` |
| Students | 26, all admitted to the run's session (0 outside it, 0 off the naming pattern); synthetic DOB 2090-06-01 |
| Every other row | reaches the run through a foreign key to one of the rows above (column "Link to the run" in §7) |
| Other sessions matching the suite's pattern | none |
| References from OUTSIDE the manifest | **0** for every foreign key (§4) |
| Payments / receipts for these students | **0** |

## 3. Issued Bonafide certificates (and the other Bonafide row)

| Certificate id | Copy | Status | Serial | Prepared | Issued | Document | Document revoked | Student |
|---|---|---|---|---|---|---|---|---|
| `s23qw3n8r0vidckucgeqvv5o` | ORIGINAL | ISSUED | BAIR8/0040 | 2026-12-15T18:26:17Z | 2026-12-15T18:26:29Z | `a0489751c4b2d798399f5aacc4e35e6a` | no | AIR8-CS-0 |
| `g1ddo286pffo5yfohpp2zvde` | ORIGINAL | ISSUED | BAIR8/0041 | 2026-12-15T18:27:31Z | 2026-12-15T18:27:36Z | `968c36f8f3763333de1937e1cce629a4` | no | AIR8-CS-21 |
| `olz8vxk2ofsphqkwqzkdmx4u` | ORIGINAL | ISSUED | BAIR8/0042 | 2026-12-15T18:27:39Z | 2026-12-15T18:27:42Z | `997a143c55150a926cead7eee7faac95` | 2026-12-15T18:27:46Z | AIR8-CS-22 |
| `ol2izu8bytnh7pdyahvwotrp` | DUPLICATE | CANCELLED | BAIR8/0042 | 2026-12-15T18:27:45Z | 2026-12-15T18:27:46Z | `e138acae5a85bde0a9add70ae18c22a0` | 2026-12-15T18:27:52Z | AIR8-CS-22 |

- **Issued Bonafides: `BAIR8/0040`, `BAIR8/0041`, `BAIR8/0042`** (ORIGINAL, ISSUED). `ol2izu8bytnh7pdyahvwotrp` is a DUPLICATE of `BAIR8/0042`, CANCELLED (the test's "cancel the duplicate" step); `BAIR8/0042`'s own document was revoked when the duplicate replaced it.
- Dependencies of each: its student's enrollment (`certificate_student_id_academic_session_id_fkey`, RESTRICT), its generated document (`certificate_document_id_fkey`, RESTRICT) → that document's stored-file row (`generated_document_file_id_fkey`, RESTRICT); the duplicate also → its original (`certificate_duplicate_of_id_fkey`, RESTRICT; CHECK `certificate_duplicate` forbids clearing it — what crashed the original cleanup). Preparer / issuer / canceller columns point at the run's users (SET NULL).
- Nothing outside the run references them. **Bonafide rows on Test outside this manifest: 0.**
- The other 21 certificates: 19 CHARACTER ISSUED (`CAIR8/0001–0019`), 1 CHARACTER DRAFT, 1 TRANSFER ISSUED (`TAIR8/0001`).

## 4. Dependent records and foreign-key relationships

Every foreign key in `pg_catalog` that points at a manifest table and has rows:

| Constraint | Child → parent | Columns | On delete | Rows | From outside the manifest |
|---|---|---|---|---:|---:|
| `session_user_id_fkey` | session → user | user_id | CASCADE | 7 | 0 (the 7 sign-in sessions are added to the manifest) |
| `role_permission_role_id_fkey` | role_permission → role | role_id | CASCADE | 1 | — (join table; all rows in manifest) |
| `user_role_user_id_fkey` | user_role → user | user_id | CASCADE | 7 | — (join table; all rows in manifest) |
| `user_role_role_id_fkey` | user_role → role | role_id | RESTRICT | 1 | — (join table; all rows in manifest) |
| `stored_file_uploaded_by_id_fkey` | stored_file → user | uploaded_by_id | SET NULL | 24 | 0 |
| `generated_document_file_id_fkey` | generated_document → stored_file | file_id | RESTRICT | 24 | 0 |
| `generated_document_generated_by_id_fkey` | generated_document → user | generated_by_id | SET NULL | 24 | 0 |
| `generated_document_revoked_by_id_fkey` | generated_document → user | revoked_by_id | SET NULL | 2 | 0 |
| `section_academic_session_id_fkey` | section → academic_session | academic_session_id | RESTRICT | 1 | 0 |
| `section_class_id_fkey` | section → school_class | class_id | RESTRICT | 1 | 0 |
| `student_admitted_session_id_fkey` | student → academic_session | admitted_session_id | RESTRICT | 26 | 0 |
| `student_enrollment_student_id_fkey` | student_enrollment → student | student_id | RESTRICT | 26 | 0 |
| `student_enrollment_academic_session_id_fkey` | student_enrollment → academic_session | academic_session_id | RESTRICT | 26 | 0 |
| `student_enrollment_section_id_academic_session_id_fkey` | student_enrollment → section | section_id + academic_session_id | RESTRICT | 26 | 0 |
| `fee_installment_academic_session_id_fkey` | fee_installment → academic_session | academic_session_id | RESTRICT | 1 | 0 |
| `fee_structure_academic_session_id_fkey` | fee_structure → academic_session | academic_session_id | RESTRICT | 1 | 0 |
| `fee_structure_class_id_fkey` | fee_structure → school_class | class_id | RESTRICT | 1 | 0 |
| `fee_structure_item_structure_id_academic_session_id_fkey` | fee_structure_item → fee_structure | structure_id + academic_session_id | CASCADE | 1 | 0 |
| `fee_structure_item_category_id_fkey` | fee_structure_item → fee_category | category_id | RESTRICT | 1 | 0 |
| `fee_structure_item_installment_id_academic_session_id_fkey` | fee_structure_item → fee_installment | installment_id + academic_session_id | RESTRICT | 1 | 0 |
| `fee_invoice_student_id_academic_session_id_fkey` | fee_invoice → student_enrollment | student_id + academic_session_id | RESTRICT | 26 | 0 |
| `fee_invoice_installment_id_academic_session_id_fkey` | fee_invoice → fee_installment | installment_id + academic_session_id | RESTRICT | 26 | 0 |
| `fee_invoice_issued_by_id_fkey` | fee_invoice → user | issued_by_id | SET NULL | 26 | 0 |
| `fee_invoice_item_invoice_id_fkey` | fee_invoice_item → fee_invoice | invoice_id | RESTRICT | 26 | 0 |
| `fee_invoice_item_category_id_fkey` | fee_invoice_item → fee_category | category_id | RESTRICT | 26 | 0 |
| `fee_invoice_structure_id_academic_session_id_fkey` | fee_invoice → fee_structure | structure_id + academic_session_id | RESTRICT | 26 | 0 |
| `certificate_student_id_academic_session_id_fkey` | certificate → student_enrollment | student_id + academic_session_id | RESTRICT | 25 | 0 |
| `certificate_duplicate_of_id_fkey` | certificate → certificate | duplicate_of_id | RESTRICT | 1 | 0 |
| `certificate_document_id_fkey` | certificate → generated_document | document_id | RESTRICT | 24 | 0 |
| `certificate_prepared_by_id_fkey` | certificate → user | prepared_by_id | SET NULL | 25 | 0 |
| `certificate_issued_by_id_fkey` | certificate → user | issued_by_id | SET NULL | 24 | 0 |
| `certificate_cancelled_by_id_fkey` | certificate → user | cancelled_by_id | SET NULL | 1 | 0 |

`audit_log` has no foreign keys (actor / entity are plain columns), so no audit row depends on, or is touched by, these deletions.

## 5. Proposed deletion order and expected rows per table

One transaction on Test only; every DELETE pinned to the exact ids in §7 and checked against the count below — any mismatch rolls the whole transaction back. No UPDATE: each SET NULL / CASCADE reference comes from a row already deleted earlier in the order.

| # | Table | Expected rows | Why here |
|---:|---|---:|---|
| 1 | certificate | 25 | 1 DUPLICATE first (FK duplicate_of_id RESTRICT + CHECK certificate_duplicate), then 24 others |
| 2 | generated_document | 24 | after certificate (certificate.document_id RESTRICT) |
| 3 | stored_file | 24 | after generated_document (file_id RESTRICT); rows only — that run used the in-memory driver, no bytes stored |
| 4 | fee_invoice_item | 26 | before fee_invoice (invoice_id RESTRICT) |
| 5 | fee_invoice | 26 | 26 ISSUED, paid 0, no payments / receipts |
| 6 | fee_structure_item | 1 | explicit (would CASCADE from fee_structure) |
| 7 | fee_structure | 1 | after its item and the invoices (structure FK RESTRICT) |
| 8 | fee_installment | 1 | after invoices / structure item (RESTRICT) |
| 9 | fee_category | 1 | after structure item / invoice items (RESTRICT) |
| 10 | student_enrollment | 26 | after certificate / fee_invoice (composite RESTRICT) |
| 11 | student | 26 | after enrollment (RESTRICT) |
| 12 | section | 1 | after enrollment (composite RESTRICT) |
| 13 | school_class | 1 | after section / structure (RESTRICT) |
| 14 | academic_session | 1 | last of the academic rows; not the current session |
| 15 | session | 7 | sign-in sessions of the 7 users (would CASCADE) |
| 16 | user_role | 7 | explicit (would CASCADE from user) |
| 17 | user | 7 | SET NULL references all come from rows already deleted above |
| 18 | role_permission | 1 | explicit (would CASCADE from role) |
| 19 | role | 1 | no other user holds it |
| | **Total** | **207** | |

## 6. What is NOT included (confirmed by the dry run)

- **Audit history:** 133 audit rows by these users and 129 about these records are kept (append-only by trigger; no FK).
- **Receipts / payments:** none exist for these students (0); `fee_payment` and allocations are not touched.
- **Sequence counters:** `cert_bonafide:all`, `cert_character:all`, `cert_transfer:all` are kept (never lowered).
- **School settings:** the settings row is not changed; its current session is not the leftover session.
- **Seeded roles and permissions:** only the run's own role `CTMXP18849_ISSUER` (held by no one else) and its one grant; the seeded roles the run's users held (PRINCIPAL, VICE_PRINCIPAL, ADMISSION_OFFICER, TEACHER, ACCOUNTANT, SUPER_ADMIN) are untouched — only the 7 user ↔ role links go.
- **Genuine Test fixtures and other runs' data:** no row outside the run is referenced or selected (every list in §7 is a fixed id set; 0 outside references in §4). The e2e families, HR fixture and every other suite's data are not in scope.
- **Immutable records:** the only issued documents in scope are this run's synthetic certificates listed in §3.

## 7. Every record (207)

### certificate (25)

| Id | Created | Identifying value | Link to the run |
|---|---|---|---|
| `s23qw3n8r0vidckucgeqvv5o` | 2026-12-15T18:26:17Z | BONAFIDE ORIGINAL ISSUED BAIR8/0040 | student AIR8-CS-0 |
| `hkisvd8952bk2jdrden5pgdg` | 2026-12-15T18:26:36Z | CHARACTER ORIGINAL ISSUED CAIR8/0002 | student AIR8-CS-1 |
| `snen4huqtye0enn3o62l6ko7` | 2026-12-15T18:26:39Z | CHARACTER ORIGINAL ISSUED CAIR8/0001 | student AIR8-CS-2 |
| `tzvq15h7mmopsjj62tq2k2j1` | 2026-12-15T18:26:40Z | CHARACTER ORIGINAL ISSUED CAIR8/0004 | student AIR8-CS-3 |
| `jtju1nv2h6zofh4y5vz0oexo` | 2026-12-15T18:26:42Z | CHARACTER ORIGINAL ISSUED CAIR8/0003 | student AIR8-CS-4 |
| `zihe9uemq1sxltcp2lvwt6pz` | 2026-12-15T18:26:43Z | CHARACTER ORIGINAL ISSUED CAIR8/0005 | student AIR8-CS-5 |
| `dz72o5u8dkl108ylveybk60z` | 2026-12-15T18:26:46Z | CHARACTER ORIGINAL ISSUED CAIR8/0006 | student AIR8-CS-6 |
| `vxexztcxrcsd7jsoof0ofabl` | 2026-12-15T18:26:47Z | CHARACTER ORIGINAL ISSUED CAIR8/0008 | student AIR8-CS-7 |
| `bcyojob2zi8rmckxihfeu4io` | 2026-12-15T18:26:49Z | CHARACTER ORIGINAL ISSUED CAIR8/0007 | student AIR8-CS-8 |
| `j3bdie81ovse9f4cyhtobem7` | 2026-12-15T18:26:51Z | CHARACTER ORIGINAL ISSUED CAIR8/0009 | student AIR8-CS-9 |
| `p7p7l2xgysa2mf8905896mjk` | 2026-12-15T18:26:53Z | CHARACTER ORIGINAL ISSUED CAIR8/0010 | student AIR8-CS-10 |
| `s8zet2s7vpxpm25pg0pxlvh2` | 2026-12-15T18:26:55Z | CHARACTER ORIGINAL ISSUED CAIR8/0011 | student AIR8-CS-11 |
| `o60qwirlq6s4zfitl4o2cfq2` | 2026-12-15T18:26:56Z | CHARACTER ORIGINAL ISSUED CAIR8/0012 | student AIR8-CS-12 |
| `g3ga6u7k5o3oskq9srgmh4sh` | 2026-12-15T18:26:59Z | CHARACTER ORIGINAL ISSUED CAIR8/0013 | student AIR8-CS-13 |
| `rdpmt842tv4barhrkf89k2db` | 2026-12-15T18:27:00Z | CHARACTER ORIGINAL ISSUED CAIR8/0014 | student AIR8-CS-14 |
| `r3t14gkeel7qqidme7nbhsji` | 2026-12-15T18:27:02Z | CHARACTER ORIGINAL ISSUED CAIR8/0016 | student AIR8-CS-15 |
| `io3hu1ohnx36mkp3ymwc5y5o` | 2026-12-15T18:27:04Z | CHARACTER ORIGINAL ISSUED CAIR8/0017 | student AIR8-CS-16 |
| `was8ngmg8z9p2qia1ijk67py` | 2026-12-15T18:27:06Z | CHARACTER ORIGINAL ISSUED CAIR8/0015 | student AIR8-CS-17 |
| `b39mx0r7t93zdq5w5efcccmu` | 2026-12-15T18:27:08Z | CHARACTER ORIGINAL ISSUED CAIR8/0018 | student AIR8-CS-18 |
| `eu5ptwn413ufvnkalsbls7tz` | 2026-12-15T18:27:09Z | CHARACTER ORIGINAL ISSUED CAIR8/0019 | student AIR8-CS-19 |
| `nh01xfek3ilexgi51ubi7iun` | 2026-12-15T18:27:12Z | CHARACTER ORIGINAL DRAFT | student AIR8-CS-20 |
| `g1ddo286pffo5yfohpp2zvde` | 2026-12-15T18:27:31Z | BONAFIDE ORIGINAL ISSUED BAIR8/0041 | student AIR8-CS-21 |
| `olz8vxk2ofsphqkwqzkdmx4u` | 2026-12-15T18:27:39Z | BONAFIDE ORIGINAL ISSUED BAIR8/0042 | student AIR8-CS-22 |
| `ol2izu8bytnh7pdyahvwotrp` | 2026-12-15T18:27:45Z | BONAFIDE DUPLICATE CANCELLED BAIR8/0042 | student AIR8-CS-22, duplicate of olz8vxk2ofsphqkwqzkdmx4u |
| `sd6oq6wbazz5oygjqovhsnte` | 2026-12-15T18:27:59Z | TRANSFER ORIGINAL ISSUED TAIR8/0001 | student AIR8-CS-23 |

### generated_document (24)

| Id | Created | Identifying value | Link to the run |
|---|---|---|---|
| `a0489751c4b2d798399f5aacc4e35e6a` | 2026-12-15T18:26:29Z | CERTIFICATE | certificate s23qw3n8r0vidckucgeqvv5o BAIR8/0040 |
| `826c3734d3682685001f14ce2d19ff79` | 2026-12-15T18:27:23Z | CERTIFICATE | certificate snen4huqtye0enn3o62l6ko7 CAIR8/0001 |
| `c59b42a49beb4363f71ddd94b59419f7` | 2026-12-15T18:27:24Z | CERTIFICATE | certificate hkisvd8952bk2jdrden5pgdg CAIR8/0002 |
| `5c6fcd5386e4b28e6ee687e17c517eb3` | 2026-12-15T18:27:25Z | CERTIFICATE | certificate jtju1nv2h6zofh4y5vz0oexo CAIR8/0003 |
| `9c93c60a92c80e82461835f247e8edc0` | 2026-12-15T18:27:25Z | CERTIFICATE | certificate tzvq15h7mmopsjj62tq2k2j1 CAIR8/0004 |
| `a477f4ded64bd95b89d3f1e4c584be2a` | 2026-12-15T18:27:25Z | CERTIFICATE | certificate zihe9uemq1sxltcp2lvwt6pz CAIR8/0005 |
| `7580d93a629a6be83248faf4a84d18d2` | 2026-12-15T18:27:26Z | CERTIFICATE | certificate dz72o5u8dkl108ylveybk60z CAIR8/0006 |
| `7497056a74e0fba241fd1b9380f3a5f4` | 2026-12-15T18:27:26Z | CERTIFICATE | certificate bcyojob2zi8rmckxihfeu4io CAIR8/0007 |
| `81b0d74d6087e1c7115f09caba292e17` | 2026-12-15T18:27:26Z | CERTIFICATE | certificate vxexztcxrcsd7jsoof0ofabl CAIR8/0008 |
| `3a3feb9f1401f54e6fcae9c5bef7d9be` | 2026-12-15T18:27:26Z | CERTIFICATE | certificate j3bdie81ovse9f4cyhtobem7 CAIR8/0009 |
| `494d4f66a9223288d8f06f5d98147f3c` | 2026-12-15T18:27:27Z | CERTIFICATE | certificate p7p7l2xgysa2mf8905896mjk CAIR8/0010 |
| `dfb5e39bfebc5e50c03ab7274651a8b7` | 2026-12-15T18:27:27Z | CERTIFICATE | certificate o60qwirlq6s4zfitl4o2cfq2 CAIR8/0012 |
| `3e80f9417466b0382f31d1c02e9a196b` | 2026-12-15T18:27:27Z | CERTIFICATE | certificate s8zet2s7vpxpm25pg0pxlvh2 CAIR8/0011 |
| `27fef69a93cbdb364c8e32cb3a280fc0` | 2026-12-15T18:27:27Z | CERTIFICATE | certificate g3ga6u7k5o3oskq9srgmh4sh CAIR8/0013 |
| `0016f84cca1cedc874be944e731981ea` | 2026-12-15T18:27:27Z | CERTIFICATE | certificate rdpmt842tv4barhrkf89k2db CAIR8/0014 |
| `7db674dd4d83cbc3c51cb5a4eef3f5fb` | 2026-12-15T18:27:28Z | CERTIFICATE | certificate r3t14gkeel7qqidme7nbhsji CAIR8/0016 |
| `f8649a62d61348205c7a1f2ddba8e7c8` | 2026-12-15T18:27:28Z | CERTIFICATE | certificate was8ngmg8z9p2qia1ijk67py CAIR8/0015 |
| `de9fc246feac9ad29a21014d85301f28` | 2026-12-15T18:27:28Z | CERTIFICATE | certificate b39mx0r7t93zdq5w5efcccmu CAIR8/0018 |
| `cc49b0e5adefdac136a1c58e7fd49d87` | 2026-12-15T18:27:28Z | CERTIFICATE | certificate io3hu1ohnx36mkp3ymwc5y5o CAIR8/0017 |
| `a24397d852e080eef48666bfd3e7487f` | 2026-12-15T18:27:29Z | CERTIFICATE | certificate eu5ptwn413ufvnkalsbls7tz CAIR8/0019 |
| `968c36f8f3763333de1937e1cce629a4` | 2026-12-15T18:27:36Z | CERTIFICATE | certificate g1ddo286pffo5yfohpp2zvde BAIR8/0041 |
| `997a143c55150a926cead7eee7faac95` | 2026-12-15T18:27:42Z | CERTIFICATE (revoked) | certificate olz8vxk2ofsphqkwqzkdmx4u BAIR8/0042 |
| `e138acae5a85bde0a9add70ae18c22a0` | 2026-12-15T18:27:46Z | CERTIFICATE (revoked) | certificate ol2izu8bytnh7pdyahvwotrp BAIR8/0042 |
| `dad1c5460cdb69bfaa2fc096483650b0` | 2026-12-15T18:28:19Z | CERTIFICATE | certificate sd6oq6wbazz5oygjqovhsnte TAIR8/0001 |

### stored_file (24)

| Id | Created | Identifying value | Link to the run |
|---|---|---|---|
| `a13sll5qpvkjrvpmgyc788gg` | 2026-12-15T18:26:29Z | certificate.pdf application/pdf 3638 B | file of document a0489751c4b2d798399f5aacc4e35e6a |
| `r1dm4npfywb1ewva13oo9fri` | 2026-12-15T18:27:23Z | certificate.pdf application/pdf 3567 B | file of document 826c3734d3682685001f14ce2d19ff79 |
| `j1kdnizt5lau1dj16physeld` | 2026-12-15T18:27:23Z | certificate.pdf application/pdf 3573 B | file of document c59b42a49beb4363f71ddd94b59419f7 |
| `tvunmtgosjhfnu2ayolgu9ih` | 2026-12-15T18:27:24Z | certificate.pdf application/pdf 3567 B | file of document 5c6fcd5386e4b28e6ee687e17c517eb3 |
| `z0aa24efx7esbic5flzya5rs` | 2026-12-15T18:27:25Z | certificate.pdf application/pdf 3569 B | file of document 9c93c60a92c80e82461835f247e8edc0 |
| `yko6l2p33p4oc8zzyu2v58xk` | 2026-12-15T18:27:25Z | certificate.pdf application/pdf 3570 B | file of document a477f4ded64bd95b89d3f1e4c584be2a |
| `fu9575n9qs9b100dfbvu3byq` | 2026-12-15T18:27:25Z | certificate.pdf application/pdf 3573 B | file of document 7580d93a629a6be83248faf4a84d18d2 |
| `v5bzciitapkgz413bcdsivbu` | 2026-12-15T18:27:25Z | certificate.pdf application/pdf 3567 B | file of document 7497056a74e0fba241fd1b9380f3a5f4 |
| `ofxvxqqastxg1h07yggjgbi7` | 2026-12-15T18:27:26Z | certificate.pdf application/pdf 3568 B | file of document 81b0d74d6087e1c7115f09caba292e17 |
| `zot1oj8ohhu68cwtl4sumnx7` | 2026-12-15T18:27:26Z | certificate.pdf application/pdf 3565 B | file of document 3a3feb9f1401f54e6fcae9c5bef7d9be |
| `m1j3twvgvf27d53kj63jt50l` | 2026-12-15T18:27:26Z | certificate.pdf application/pdf 3572 B | file of document 494d4f66a9223288d8f06f5d98147f3c |
| `bgb1fnk2xrh7l4nllhngires` | 2026-12-15T18:27:27Z | certificate.pdf application/pdf 3576 B | file of document dfb5e39bfebc5e50c03ab7274651a8b7 |
| `e1x5e53jfl73hw2kj5cpzdae` | 2026-12-15T18:27:27Z | certificate.pdf application/pdf 3566 B | file of document 3e80f9417466b0382f31d1c02e9a196b |
| `bpjmlxirzdgnil64msjdxnw4` | 2026-12-15T18:27:27Z | certificate.pdf application/pdf 3572 B | file of document 27fef69a93cbdb364c8e32cb3a280fc0 |
| `nu2403mcix1do7zuvj7tvme9` | 2026-12-15T18:27:27Z | certificate.pdf application/pdf 3567 B | file of document 0016f84cca1cedc874be944e731981ea |
| `jhs8g4k36g07ji31nyxjgtdl` | 2026-12-15T18:27:28Z | certificate.pdf application/pdf 3579 B | file of document 7db674dd4d83cbc3c51cb5a4eef3f5fb |
| `ibhpi0ahloxrjzly6basqq2v` | 2026-12-15T18:27:28Z | certificate.pdf application/pdf 3573 B | file of document f8649a62d61348205c7a1f2ddba8e7c8 |
| `eeine03gb2w22w18iz789339` | 2026-12-15T18:27:28Z | certificate.pdf application/pdf 3578 B | file of document de9fc246feac9ad29a21014d85301f28 |
| `e2jxpv8su3h8k8m390ukcixr` | 2026-12-15T18:27:28Z | certificate.pdf application/pdf 3572 B | file of document cc49b0e5adefdac136a1c58e7fd49d87 |
| `xz7hjevmq8656mfn7h450ta5` | 2026-12-15T18:27:28Z | certificate.pdf application/pdf 3570 B | file of document a24397d852e080eef48666bfd3e7487f |
| `x0omnfsfyn03hgtdvx2s6fzn` | 2026-12-15T18:27:35Z | certificate.pdf application/pdf 3629 B | file of document 968c36f8f3763333de1937e1cce629a4 |
| `zpib5ixdvhzl785xobpno1vm` | 2026-12-15T18:27:42Z | certificate.pdf application/pdf 3635 B | file of document 997a143c55150a926cead7eee7faac95 |
| `t37z8ims0gk22xxneqahyniw` | 2026-12-15T18:27:46Z | certificate.pdf application/pdf 3996 B | file of document e138acae5a85bde0a9add70ae18c22a0 |
| `zj457y8wn6tn5to94gcew9kp` | 2026-12-15T18:28:19Z | certificate.pdf application/pdf 5012 B | file of document dad1c5460cdb69bfaa2fc096483650b0 |

### fee_invoice_item (26)

| Id | Created | Identifying value | Link to the run |
|---|---|---|---|
| `tk7du56ojuhwsdg2yb3fty31` | — | STRUCTURE 1500.00 | invoice IWLTG/00381 |
| `hmjpele4o4e12nvknl89edih` | — | STRUCTURE 1500.00 | invoice IWLTG/00382 |
| `p8pin3w0ll3358agrc85zhtr` | — | STRUCTURE 1500.00 | invoice IWLTG/00383 |
| `n353c15ogmkhjnvys905bjs6` | — | STRUCTURE 1500.00 | invoice IWLTG/00384 |
| `w3955wtj7jd9cxnv75d26gmt` | — | STRUCTURE 1500.00 | invoice IWLTG/00385 |
| `voa1xukbtk8fqdlczgq8i1lr` | — | STRUCTURE 1500.00 | invoice IWLTG/00386 |
| `qqcjk080f8gssz1yqr6tukry` | — | STRUCTURE 1500.00 | invoice IWLTG/00387 |
| `tgsiagq3mp0v39t0c7at54em` | — | STRUCTURE 1500.00 | invoice IWLTG/00388 |
| `w5q1jgsooqbm5ll2s1i2hpyx` | — | STRUCTURE 1500.00 | invoice IWLTG/00389 |
| `ys8byt9co8wbff5ah52546j6` | — | STRUCTURE 1500.00 | invoice IWLTG/00390 |
| `f15aeph8d8puhpoaqozsnc5n` | — | STRUCTURE 1500.00 | invoice IWLTG/00391 |
| `nawaem50qiv23vxf2lr2e2o3` | — | STRUCTURE 1500.00 | invoice IWLTG/00392 |
| `qlobmdev4jna1rht0fmnyj1r` | — | STRUCTURE 1500.00 | invoice IWLTG/00393 |
| `xysql2l9knn9i8ls3t6fc90x` | — | STRUCTURE 1500.00 | invoice IWLTG/00394 |
| `egheb96qhhj269qb86ue42cv` | — | STRUCTURE 1500.00 | invoice IWLTG/00395 |
| `eg3k5nc7u0fvglilmd88vsg7` | — | STRUCTURE 1500.00 | invoice IWLTG/00396 |
| `vexejszdrtqe3cjzb3pvnhwd` | — | STRUCTURE 1500.00 | invoice IWLTG/00397 |
| `y0qvbvhvhyqsf9g9m9qvlo27` | — | STRUCTURE 1500.00 | invoice IWLTG/00398 |
| `ru6rzi1o9iz1x8fga8eja13n` | — | STRUCTURE 1500.00 | invoice IWLTG/00399 |
| `i6iilgje1gcfp9opux3f6cxs` | — | STRUCTURE 1500.00 | invoice IWLTG/00400 |
| `rszjudgl0blxrxu7ny1tqcbc` | — | STRUCTURE 1500.00 | invoice IWLTG/00401 |
| `a66bmsntvujs1kdhuxj85dto` | — | STRUCTURE 1500.00 | invoice IWLTG/00402 |
| `u4d03cmxqtidettl67m4ij3z` | — | STRUCTURE 1500.00 | invoice IWLTG/00403 |
| `lzc05vpaacb90zpq98mtq86g` | — | STRUCTURE 1500.00 | invoice IWLTG/00404 |
| `qz3bnk80phodu2iduq42c4xi` | — | STRUCTURE 1500.00 | invoice IWLTG/00405 |
| `r4wgt0kuru3wr903hgvqibf0` | — | STRUCTURE 1500.00 | invoice IWLTG/00406 |

### fee_invoice (26)

| Id | Created | Identifying value | Link to the run |
|---|---|---|---|
| `0f59ae95-3b27-498e-aeeb-394f792ec900` | 2026-12-15T18:27:56Z | IWLTG/00381 ISSUED total 1500.00 paid 0.00 | student AIR8-CS-0 |
| `3dc8498c-50d7-4b12-9364-243381274fca` | 2026-12-15T18:27:56Z | IWLTG/00382 ISSUED total 1500.00 paid 0.00 | student AIR8-CS-1 |
| `bdd29dda-bbb3-4d1b-90cf-9dda1b1b6bfc` | 2026-12-15T18:27:56Z | IWLTG/00383 ISSUED total 1500.00 paid 0.00 | student AIR8-CS-10 |
| `177b84f0-27c3-45fc-9cff-2dd21875defe` | 2026-12-15T18:27:56Z | IWLTG/00384 ISSUED total 1500.00 paid 0.00 | student AIR8-CS-11 |
| `44c7aba1-5c94-40b8-8140-88a86abd7483` | 2026-12-15T18:27:56Z | IWLTG/00385 ISSUED total 1500.00 paid 0.00 | student AIR8-CS-12 |
| `ca12da20-7e48-49dc-8ac5-d94b1913b442` | 2026-12-15T18:27:56Z | IWLTG/00386 ISSUED total 1500.00 paid 0.00 | student AIR8-CS-13 |
| `fb1b01d0-6b77-4b8b-bae3-2fca664c84b7` | 2026-12-15T18:27:56Z | IWLTG/00387 ISSUED total 1500.00 paid 0.00 | student AIR8-CS-14 |
| `87ff3bf4-a71b-48e8-9592-b1ce5c2d96ea` | 2026-12-15T18:27:56Z | IWLTG/00388 ISSUED total 1500.00 paid 0.00 | student AIR8-CS-15 |
| `ac267854-3ac7-488e-8e9e-e39f287f9288` | 2026-12-15T18:27:56Z | IWLTG/00389 ISSUED total 1500.00 paid 0.00 | student AIR8-CS-16 |
| `7d1e6159-8c3e-48fe-bf64-d06bdcb551e3` | 2026-12-15T18:27:56Z | IWLTG/00390 ISSUED total 1500.00 paid 0.00 | student AIR8-CS-17 |
| `62ac4f05-bab2-4a1c-bcf6-f0754ec950b6` | 2026-12-15T18:27:56Z | IWLTG/00391 ISSUED total 1500.00 paid 0.00 | student AIR8-CS-18 |
| `b28f5499-7ee8-4266-b893-034831d8f790` | 2026-12-15T18:27:56Z | IWLTG/00392 ISSUED total 1500.00 paid 0.00 | student AIR8-CS-19 |
| `2605ff39-06b0-47d0-bac3-a24bcf7db180` | 2026-12-15T18:27:56Z | IWLTG/00393 ISSUED total 1500.00 paid 0.00 | student AIR8-CS-2 |
| `bf1dac8a-22f2-448e-a7bd-4b2e779202d6` | 2026-12-15T18:27:56Z | IWLTG/00394 ISSUED total 1500.00 paid 0.00 | student AIR8-CS-20 |
| `3df08c63-c670-43c0-9b7a-405d78ebdbb8` | 2026-12-15T18:27:56Z | IWLTG/00395 ISSUED total 1500.00 paid 0.00 | student AIR8-CS-21 |
| `3db0183e-c992-4969-b4f5-7c9e98d2e3e3` | 2026-12-15T18:27:56Z | IWLTG/00396 ISSUED total 1500.00 paid 0.00 | student AIR8-CS-22 |
| `5868dcff-967a-43d2-a8da-42c3515c0b97` | 2026-12-15T18:27:56Z | IWLTG/00397 ISSUED total 1500.00 paid 0.00 | student AIR8-CS-23 |
| `79c132e3-163b-4f20-ae56-9530a602d486` | 2026-12-15T18:27:56Z | IWLTG/00398 ISSUED total 1500.00 paid 0.00 | student AIR8-CS-24 |
| `17418ebc-fabb-4464-8f29-388b8968a69c` | 2026-12-15T18:27:56Z | IWLTG/00399 ISSUED total 1500.00 paid 0.00 | student AIR8-CS-25 |
| `c209d3aa-5a09-4955-bc4b-95f5aa049297` | 2026-12-15T18:27:56Z | IWLTG/00400 ISSUED total 1500.00 paid 0.00 | student AIR8-CS-3 |
| `8d8ddf32-ee53-494c-a8b4-e244d41ecedd` | 2026-12-15T18:27:56Z | IWLTG/00401 ISSUED total 1500.00 paid 0.00 | student AIR8-CS-4 |
| `468eae07-630e-45e1-b6ee-cb6c5a99460b` | 2026-12-15T18:27:56Z | IWLTG/00402 ISSUED total 1500.00 paid 0.00 | student AIR8-CS-5 |
| `92b277d9-6d64-4b2d-abc2-611c64cd26d8` | 2026-12-15T18:27:56Z | IWLTG/00403 ISSUED total 1500.00 paid 0.00 | student AIR8-CS-6 |
| `38fafd70-16c5-473a-832d-833ad6f807cb` | 2026-12-15T18:27:56Z | IWLTG/00404 ISSUED total 1500.00 paid 0.00 | student AIR8-CS-7 |
| `8ddbd442-c5c5-4d9b-983a-3b8168a69396` | 2026-12-15T18:27:56Z | IWLTG/00405 ISSUED total 1500.00 paid 0.00 | student AIR8-CS-8 |
| `dabfa6f2-223a-4b6c-bd11-c6a108b07c24` | 2026-12-15T18:27:56Z | IWLTG/00406 ISSUED total 1500.00 paid 0.00 | student AIR8-CS-9 |

### fee_structure_item (1)

| Id | Created | Identifying value | Link to the run |
|---|---|---|---|
| `gf0auww6hgz5do1wu7xk3uex` | — | amount 1500.00 | structure rc2fhlbgpx2w0lt64lryvzwl, category AIR8TUI |

### fee_structure (1)

| Id | Created | Identifying value | Link to the run |
|---|---|---|---|
| `rc2fhlbgpx2w0lt64lryvzwl` | 2026-12-15T18:26:13Z | Nine | session ctmxp18849-2594 |

### fee_installment (1)

| Id | Created | Identifying value | Link to the run |
|---|---|---|---|
| `phl20gsjdm799vso2n04z1vz` | 2026-12-15T18:26:10Z | Q1 | session ctmxp18849-2594 |

### fee_category (1)

| Id | Created | Identifying value | Link to the run |
|---|---|---|---|
| `jscictcuvipzh5tnq1eepxpc` | 2026-12-15T18:26:09Z | AIR8TUI "ctmxp18849 Tuition" | code <tag>TUI |

### student_enrollment (26)

| Id | Created | Identifying value | Link to the run |
|---|---|---|---|
| `eejgtrijswab0tf7uni3jdgl` | 2026-12-15T18:26:02Z | AIR8-CS-0 ACTIVE | session ctmxp18849-2594, section AIR8C9-A |
| `ynykng6h7zd9eewaupx5j7jr` | 2026-12-15T18:26:02Z | AIR8-CS-1 ACTIVE | session ctmxp18849-2594, section AIR8C9-A |
| `pq0rx4eqinhu34k7ji3qer7m` | 2026-12-15T18:26:02Z | AIR8-CS-2 ACTIVE | session ctmxp18849-2594, section AIR8C9-A |
| `z11j15zh41nkv212mpkli6un` | 2026-12-15T18:26:02Z | AIR8-CS-3 ACTIVE | session ctmxp18849-2594, section AIR8C9-A |
| `acbuq1swou3drk6mh1iq5r42` | 2026-12-15T18:26:03Z | AIR8-CS-4 ACTIVE | session ctmxp18849-2594, section AIR8C9-A |
| `ehx3f7t9982azadr02tsw96z` | 2026-12-15T18:26:03Z | AIR8-CS-5 ACTIVE | session ctmxp18849-2594, section AIR8C9-A |
| `pv3nudiql6azcmx7jler6l8a` | 2026-12-15T18:26:03Z | AIR8-CS-6 ACTIVE | session ctmxp18849-2594, section AIR8C9-A |
| `wb4zttv6zf5mzsjsgcmx954w` | 2026-12-15T18:26:04Z | AIR8-CS-7 ACTIVE | session ctmxp18849-2594, section AIR8C9-A |
| `i02zog59f749iavhku9lm5rr` | 2026-12-15T18:26:04Z | AIR8-CS-8 ACTIVE | session ctmxp18849-2594, section AIR8C9-A |
| `uuwe93xprr5scnfgzbfahksg` | 2026-12-15T18:26:04Z | AIR8-CS-9 ACTIVE | session ctmxp18849-2594, section AIR8C9-A |
| `wxj1idkl0x1m7jqdfnmwmeh1` | 2026-12-15T18:26:05Z | AIR8-CS-10 ACTIVE | session ctmxp18849-2594, section AIR8C9-A |
| `no4g4gtwliwye0wt64raj50h` | 2026-12-15T18:26:05Z | AIR8-CS-11 ACTIVE | session ctmxp18849-2594, section AIR8C9-A |
| `n8dbgg98uj7lh3x7bncix4od` | 2026-12-15T18:26:06Z | AIR8-CS-12 ACTIVE | session ctmxp18849-2594, section AIR8C9-A |
| `yitxm9npw9y9gn0g8zhyhlhd` | 2026-12-15T18:26:06Z | AIR8-CS-13 ACTIVE | session ctmxp18849-2594, section AIR8C9-A |
| `dllwefqai4ac9xh5yj2kwr5b` | 2026-12-15T18:26:06Z | AIR8-CS-14 ACTIVE | session ctmxp18849-2594, section AIR8C9-A |
| `hgbbax2fb7s2etegpmpj8cfo` | 2026-12-15T18:26:06Z | AIR8-CS-15 ACTIVE | session ctmxp18849-2594, section AIR8C9-A |
| `ef8qjhfypqk2zo6zgf1j0zcx` | 2026-12-15T18:26:07Z | AIR8-CS-16 ACTIVE | session ctmxp18849-2594, section AIR8C9-A |
| `aze0pfdnhnacaefkl0h37z9o` | 2026-12-15T18:26:07Z | AIR8-CS-17 ACTIVE | session ctmxp18849-2594, section AIR8C9-A |
| `tj96831kwk0d1cgsvmu1kji6` | 2026-12-15T18:26:07Z | AIR8-CS-18 ACTIVE | session ctmxp18849-2594, section AIR8C9-A |
| `elv45ufg2hfm9p0nsy2i9u51` | 2026-12-15T18:26:07Z | AIR8-CS-19 ACTIVE | session ctmxp18849-2594, section AIR8C9-A |
| `a3eqbi3t6y43tl5rh606ojbo` | 2026-12-15T18:26:08Z | AIR8-CS-20 ACTIVE | session ctmxp18849-2594, section AIR8C9-A |
| `gey3lt2j3pgj4mqiiwg14dgm` | 2026-12-15T18:26:08Z | AIR8-CS-21 ACTIVE | session ctmxp18849-2594, section AIR8C9-A |
| `ttijgx34rl5q3f8dk8zum965` | 2026-12-15T18:26:08Z | AIR8-CS-22 ACTIVE | session ctmxp18849-2594, section AIR8C9-A |
| `b4h9z74p763fzeu8mceepv1b` | 2026-12-15T18:26:08Z | AIR8-CS-23 LEFT | session ctmxp18849-2594, section AIR8C9-A |
| `trb9xvy4ox5i6i5s8gkau9af` | 2026-12-15T18:26:09Z | AIR8-CS-24 ACTIVE | session ctmxp18849-2594, section AIR8C9-A |
| `ab0yry49sgma9jeiu7z77nju` | 2026-12-15T18:26:09Z | AIR8-CS-25 ACTIVE | session ctmxp18849-2594, section AIR8C9-A |

### student (26)

| Id | Created | Identifying value | Link to the run |
|---|---|---|---|
| `d89pr4bfi16rx5hf6etehuop` | 2026-12-15T18:26:01Z | AIR8-CS-0 / AIR8-CA-0 | admitted to ctmxp18849-2594 |
| `znn2ky65y5hbwwgt8iyl6gvr` | 2026-12-15T18:26:02Z | AIR8-CS-1 / AIR8-CA-1 | admitted to ctmxp18849-2594 |
| `mybm6xhbjuhn5k6dptwak9et` | 2026-12-15T18:26:02Z | AIR8-CS-2 / AIR8-CA-2 | admitted to ctmxp18849-2594 |
| `mg3mgm5nw9m0ny4anaoafh7j` | 2026-12-15T18:26:02Z | AIR8-CS-3 / AIR8-CA-3 | admitted to ctmxp18849-2594 |
| `ocklmruo87ns4k5elza2cqa5` | 2026-12-15T18:26:02Z | AIR8-CS-4 / AIR8-CA-4 | admitted to ctmxp18849-2594 |
| `hegix4muzddp8qiyxupo2f59` | 2026-12-15T18:26:03Z | AIR8-CS-5 / AIR8-CA-5 | admitted to ctmxp18849-2594 |
| `vjk3zkjda1y1hl7sdl041hmk` | 2026-12-15T18:26:03Z | AIR8-CS-6 / AIR8-CA-6 | admitted to ctmxp18849-2594 |
| `brn6jz4m65zn8blom3tujwek` | 2026-12-15T18:26:03Z | AIR8-CS-7 / AIR8-CA-7 | admitted to ctmxp18849-2594 |
| `je580aytlt3zdxrbhzfjrdjw` | 2026-12-15T18:26:04Z | AIR8-CS-8 / AIR8-CA-8 | admitted to ctmxp18849-2594 |
| `tsqrjbunhzkvoe4vvrgzm9pw` | 2026-12-15T18:26:04Z | AIR8-CS-9 / AIR8-CA-9 | admitted to ctmxp18849-2594 |
| `t6rjl0vm97q94y7dne86i8tr` | 2026-12-15T18:26:05Z | AIR8-CS-10 / AIR8-CA-10 | admitted to ctmxp18849-2594 |
| `e8q2b5934v4swxoyf7ivds94` | 2026-12-15T18:26:05Z | AIR8-CS-11 / AIR8-CA-11 | admitted to ctmxp18849-2594 |
| `p3sa6em0skz0jcjme0wmvrky` | 2026-12-15T18:26:05Z | AIR8-CS-12 / AIR8-CA-12 | admitted to ctmxp18849-2594 |
| `pgzaeae93ahruhg11hayp4lc` | 2026-12-15T18:26:06Z | AIR8-CS-13 / AIR8-CA-13 | admitted to ctmxp18849-2594 |
| `jgy4nmvutxwfn7fq4tyko5ki` | 2026-12-15T18:26:06Z | AIR8-CS-14 / AIR8-CA-14 | admitted to ctmxp18849-2594 |
| `f8s10n6dsc6ux0csnj4pmw57` | 2026-12-15T18:26:06Z | AIR8-CS-15 / AIR8-CA-15 | admitted to ctmxp18849-2594 |
| `n851cl39kym5gqpvt52n8m8g` | 2026-12-15T18:26:07Z | AIR8-CS-16 / AIR8-CA-16 | admitted to ctmxp18849-2594 |
| `v5598x3ljwqstcwbr2anwxa5` | 2026-12-15T18:26:07Z | AIR8-CS-17 / AIR8-CA-17 | admitted to ctmxp18849-2594 |
| `ukm7tji603dpe2be7t1w0auk` | 2026-12-15T18:26:07Z | AIR8-CS-18 / AIR8-CA-18 | admitted to ctmxp18849-2594 |
| `x8cirlgzcgt3lie5df5ta49g` | 2026-12-15T18:26:07Z | AIR8-CS-19 / AIR8-CA-19 | admitted to ctmxp18849-2594 |
| `fdw0uluecjzyiafldmqviluf` | 2026-12-15T18:26:08Z | AIR8-CS-20 / AIR8-CA-20 | admitted to ctmxp18849-2594 |
| `soypk2jnwd100ta44zd3dfd6` | 2026-12-15T18:26:08Z | AIR8-CS-21 / AIR8-CA-21 | admitted to ctmxp18849-2594 |
| `zl0ibh400u43iideprg0pqob` | 2026-12-15T18:26:08Z | AIR8-CS-22 / AIR8-CA-22 | admitted to ctmxp18849-2594 |
| `lg3kqebmhr1fmlz2qq6wdhdt` | 2026-12-15T18:26:08Z | AIR8-CS-23 / AIR8-CA-23 | admitted to ctmxp18849-2594 |
| `mu617b2fvz6mo8coy6n1db8j` | 2026-12-15T18:26:09Z | AIR8-CS-24 / AIR8-CA-24 | admitted to ctmxp18849-2594 |
| `zl9g5x7xuw34hfbl5zayreop` | 2026-12-15T18:26:09Z | AIR8-CS-25 / AIR8-CA-25 | admitted to ctmxp18849-2594 |

### section (1)

| Id | Created | Identifying value | Link to the run |
|---|---|---|---|
| `efb1tbj7uzr253ne3axrtv21` | 2026-12-15T18:26:01Z | AIR8C9-A | academic_session ctmxp18849-2594 |

### school_class (1)

| Id | Created | Identifying value | Link to the run |
|---|---|---|---|
| `zwif46zfh2wbo52sgm7nuef7` | 2026-12-15T18:26:01Z | AIR8C9 "ctmxp18849 nine" | used by the run session's section |

### academic_session (1)

| Id | Created | Identifying value | Link to the run |
|---|---|---|---|
| `dmd7bnk8vhxpnsyxa0xs8skf` | 2026-12-15T18:26:01Z | ctmxp18849-2594 | name = <run>-<year> |

### session (7)

| Id | Created | Identifying value | Link to the run |
|---|---|---|---|
| `pz00cq1nk787hzrz8lmueyq5` | 2026-12-15T18:25:49Z | sign-in session | user ctmxp18849-prin |
| `yummoc9bg0on3pk3lp5riqeb` | 2026-12-15T18:25:52Z | sign-in session | user ctmxp18849-vp |
| `zsnl5a1vufe6ac40o62m57xh` | 2026-12-15T18:25:53Z | sign-in session | user ctmxp18849-adm |
| `bd8wcs442pr1m2oeihze78ls` | 2026-12-15T18:25:55Z | sign-in session | user ctmxp18849-teach |
| `adztexadlxz23vz5lsllzkkh` | 2026-12-15T18:25:56Z | sign-in session | user ctmxp18849-acc |
| `r4a4pwl45k75vpiuoxmkbhrt` | 2026-12-15T18:25:58Z | sign-in session | user ctmxp18849-sa |
| `dcsaj65j3otquyjv97zrpdsb` | 2026-12-15T18:26:00Z | sign-in session | user ctmxp18849-bare |

### user_role (7)

| Id | Created | Identifying value | Link to the run |
|---|---|---|---|
| `f4quheepchch6kdfevp5vguh:zuw2f2q7smtwqfwz33h0c1es` | — | PRINCIPAL | user ctmxp18849-prin |
| `mfa0w2j19qr0blboefd213pr:j8rh918te91ghc26l9mulbke` | — | VICE_PRINCIPAL | user ctmxp18849-vp |
| `nxcxf2dduyp5sxnktbbjpviz:ucm74uaj1rkpqpvuw7au03jg` | — | ADMISSION_OFFICER | user ctmxp18849-adm |
| `zde8o541081m6c9j0uhvxe82:uurpptxwyq6bvbujdwuy04r7` | — | TEACHER | user ctmxp18849-teach |
| `nz9sqh9elg407mu405womfcn:vbfx3p7idlrla7xxijf6qncb` | — | ACCOUNTANT | user ctmxp18849-acc |
| `mdex03pnpljz8uhnc0bl0spv:k0ah1u51i8r2f1w34djxcngn` | — | SUPER_ADMIN | user ctmxp18849-sa |
| `urpjs1h0kgtnhjg6xe32dkoi:xw5o4b6srvnov1nk0wvggg36` | — | CTMXP18849_ISSUER | user ctmxp18849-bare |

### user (7)

| Id | Created | Identifying value | Link to the run |
|---|---|---|---|
| `f4quheepchch6kdfevp5vguh` | 2026-12-15T18:25:49Z | ctmxp18849-prin | username <run>-* |
| `mfa0w2j19qr0blboefd213pr` | 2026-12-15T18:25:51Z | ctmxp18849-vp | username <run>-* |
| `nxcxf2dduyp5sxnktbbjpviz` | 2026-12-15T18:25:53Z | ctmxp18849-adm | username <run>-* |
| `zde8o541081m6c9j0uhvxe82` | 2026-12-15T18:25:54Z | ctmxp18849-teach | username <run>-* |
| `nz9sqh9elg407mu405womfcn` | 2026-12-15T18:25:56Z | ctmxp18849-acc | username <run>-* |
| `mdex03pnpljz8uhnc0bl0spv` | 2026-12-15T18:25:57Z | ctmxp18849-sa | username <run>-* |
| `urpjs1h0kgtnhjg6xe32dkoi` | 2026-12-15T18:26:00Z | ctmxp18849-bare | username <run>-* |

### role_permission (1)

| Id | Created | Identifying value | Link to the run |
|---|---|---|---|
| `xw5o4b6srvnov1nk0wvggg36:qkwo91vnjvzxhlzeo1t7b0sy` | — | certificate.issue (ALL) | role CTMXP18849_ISSUER |

### role (1)

| Id | Created | Identifying value | Link to the run |
|---|---|---|---|
| `xw5o4b6srvnov1nk0wvggg36` | 2026-12-15T18:25:59Z | CTMXP18849_ISSUER | key <RUN>_ISSUER |

**Status: executed on Test 2026-12-16 after owner approval.**
