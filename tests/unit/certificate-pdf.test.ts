import { createElement } from "react";
import { describe, expect, it } from "vitest";
import { renderPdf } from "@/lib/pdf/render";
import { parentage, printDate, type CertificateSnapshot } from "@/modules/certificates/certificate-rules";
import { buildBranding } from "@/modules/documents/branding";
import { CertificateDocument } from "@/modules/documents/templates/certificate";
import { FALLBACK_PROFILE } from "@/modules/settings/settings.public";
import { extractTextRuns, nonWinAnsiChars, pageText } from "../pdf-text";

const student: CertificateSnapshot["student"] = {
  name: "Synthetic Pupil",
  studentCode: "STU-2026-0001",
  admissionNo: "ADM-2026-0007",
  dob: "2014-05-09",
  gender: "FEMALE",
  admissionDate: "2020-04-01",
  fatherName: "Synthetic Parent",
  motherName: "Synthetic Mother",
  guardianName: null,
  className: "Class 8",
  sectionCode: "A",
  sessionName: "2026-27",
  leftOn: "2027-03-31",
};
const snap = (type: CertificateSnapshot["type"], fields: CertificateSnapshot["fields"]): CertificateSnapshot => ({ v: 1, type, serialNo: `${type.slice(0, 2)}/2027/0042`, issuedOn: "2027-04-02", student, fields });

async function textOf(s: CertificateSnapshot, duplicate = false) {
  const pdf = await renderPdf(createElement(CertificateDocument, { branding: buildBranding(FALLBACK_PROFILE), snapshot: s, verificationCode: "ABCD-EFGH-JKLM", duplicate, generatedAt: new Date() }));
  expect(pdf.subarray(0, 5).toString()).toBe("%PDF-");
  return pageText(extractTextRuns(pdf), 1);
}

describe("certificate PDFs (fixed templates, from the snapshot only)", () => {
  it("bonafide: parentage, class, purpose, serial and verification code; WinAnsi only", async () => {
    const t = await textOf(snap("BONAFIDE", { purpose: "Opening a bank account" }));
    for (const s of ["BONAFIDE CERTIFICATE", "BO/2027/0042", "daughter of Synthetic Parent", "Class 8", "2026-27", "Opening a bank account", "09 May 2014", "ABCD-EFGH-JKLM"]) expect(t).toContain(s);
    expect(t).not.toContain("DUPLICATE");
    expect(nonWinAnsiChars(t)).toEqual([]);
  }, 30_000);

  it("character: conduct and the leaving date", async () => {
    const t = await textOf(snap("CHARACTER", { conduct: "Good", remarks: null }));
    for (const s of ["CHARACTER CERTIFICATE", "Good", "31 Mar 2027"]) expect(t).toContain(s);
    expect(nonWinAnsiChars(t)).toEqual([]);
  }, 30_000);

  it("transfer: the board-style rows; a duplicate is stamped DUPLICATE", async () => {
    const t = await textOf(
      snap("TRANSFER", { reasonForLeaving: "Family relocation", lastClassPassed: "Class 7", qualifiedForPromotion: "YES", duesPaidUpTo: "March 2027", workingDays: 220, daysPresent: 201, subjectsStudied: "English, Hindi, Mathematics", conduct: "Good", applicationDate: "2027-03-25", remarks: null }),
      true,
    );
    for (const s of ["TRANSFER CERTIFICATE", "DUPLICATE", "Family relocation", "Class 7", "220 / 201", "Synthetic Mother", "25 Mar 2027", "02 Apr 2027", "ADM-2026-0007 / STU-2026-0001"]) expect(t).toContain(s);
    expect(nonWinAnsiChars(t)).toEqual([]);
  }, 30_000);

  it("helpers: dates are timezone-independent; parentage falls back father → mother → guardian", () => {
    expect(printDate("2027-01-05")).toBe("05 Jan 2027");
    expect(printDate(null)).toBe("-");
    expect(printDate("05/01/2027")).toBe("-");
    expect(parentage({ ...student, gender: "MALE", fatherName: null })).toBe("son of Synthetic Mother");
    expect(parentage({ ...student, gender: "OTHER", fatherName: null, motherName: null, guardianName: "Synthetic Guardian" })).toBe("ward of Synthetic Guardian");
    expect(parentage({ ...student, fatherName: null, motherName: null })).toBeNull();
  });
});
