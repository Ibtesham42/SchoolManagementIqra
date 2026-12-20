import { Document, Text, View } from "@react-pdf/renderer";
import { CERT_TYPE_LABEL, parentage, printDate, type CertificateSnapshot } from "@/modules/certificates/certificate-rules";
import type { SchoolBranding } from "../branding";
import { KeyValueRows, LetterheadPage, SignatureLine, styles } from "./letterhead";

/**
 * Bonafide / character / transfer certificates (Phase 7C, O24): fixed neutral wording, rendered only from the frozen
 * SNAPSHOT, so later record edits never change a printed certificate. The verification code is printed but is not part
 * of the snapshot (only its HMAC is stored). `verifyAt` (Phase 8A-M1, ADR-052): the public check page's address, printed as
 * plain text and never with the code in it. WinAnsi only (KI-051).
 */
const stamp = { fontFamily: "Helvetica-Bold", fontSize: 12, textAlign: "center" as const, borderWidth: 1.5, paddingVertical: 4, marginBottom: 10, letterSpacing: 2 };
const para = { ...styles.paragraph, marginBottom: 8 };

const QUALIFIED: Record<string, string> = { YES: "Yes", NO: "No", NOT_APPLICABLE: "Not applicable" };
const str = (v: string | number | null | undefined) => (v === null || v === undefined || v === "" ? "-" : String(v));

function BonafideBody({ s }: { s: CertificateSnapshot }) {
  const st = s.student;
  const of = parentage(st);
  return (
    <View>
      <Text style={para}>
        This is to certify that {st.name}
        {of ? `, ${of},` : ""} is a bonafide student of this school, studying in Class {st.className} (Section {st.sectionCode}) during the academic session {st.sessionName}.
      </Text>
      <Text style={para}>
        Admission no. {st.admissionNo}, student ID {st.studentCode}. Date of birth as per school records: {printDate(st.dob)}.
      </Text>
      <Text style={para}>This certificate is issued on request for the purpose of: {str(s.fields.purpose)}.</Text>
    </View>
  );
}

function CharacterBody({ s }: { s: CertificateSnapshot }) {
  const st = s.student;
  const of = parentage(st);
  return (
    <View>
      <Text style={para}>
        This is to certify that {st.name}
        {of ? `, ${of},` : ""} (admission no. {st.admissionNo}) has been a student of this school since {printDate(st.admissionDate)}
        {st.leftOn ? ` until ${printDate(st.leftOn)}` : ""}, last in Class {st.className} during the academic session {st.sessionName}.
      </Text>
      <Text style={para}>To the best of the school&apos;s knowledge, the student&apos;s conduct and character have been: {str(s.fields.conduct)}.</Text>
      {s.fields.remarks ? <Text style={para}>Remarks: {str(s.fields.remarks)}</Text> : null}
    </View>
  );
}

function TransferBody({ s }: { s: CertificateSnapshot }) {
  const st = s.student;
  const f = s.fields;
  const rows: [string, string][] = [
    ["Name of the student", st.name],
    ["Father's name", str(st.fatherName)],
    ["Mother's name", str(st.motherName)],
    ...(st.guardianName ? ([["Guardian's name", st.guardianName]] as [string, string][]) : []),
    ["Date of birth (as per admission register)", printDate(st.dob)],
    ["Admission no. / student ID", `${st.admissionNo} / ${st.studentCode}`],
    ["Date of admission", printDate(st.admissionDate)],
    ["Class in which last studied", `${st.className} (Section ${st.sectionCode}), session ${st.sessionName}`],
    ["Last class passed", str(f.lastClassPassed)],
    ["Qualified for promotion", QUALIFIED[String(f.qualifiedForPromotion)] ?? "-"],
    ["School dues paid up to", str(f.duesPaidUpTo)],
    ["Working days / days present", f.workingDays === null && f.daysPresent === null ? "-" : `${str(f.workingDays)} / ${str(f.daysPresent)}`],
    ["Subjects studied", str(f.subjectsStudied)],
    ["General conduct", str(f.conduct)],
    ["Date of leaving the school", printDate(st.leftOn)],
    ["Reason for leaving", str(f.reasonForLeaving)],
    ["Date of application for the certificate", printDate(typeof f.applicationDate === "string" ? f.applicationDate : null)],
    ["Date of issue", printDate(s.issuedOn)],
    ["Remarks", str(f.remarks)],
  ];
  return <KeyValueRows rows={rows} />;
}

export function CertificateDocument({
  branding,
  snapshot,
  verificationCode,
  verifyAt,
  duplicate,
  generatedAt,
}: {
  branding: SchoolBranding;
  snapshot: CertificateSnapshot;
  verificationCode: string;
  /** e.g. "school.example.org/verify"; omitted: the office-only wording. */
  verifyAt?: string;
  duplicate: boolean;
  generatedAt: Date;
}) {
  const s = snapshot;
  const title = CERT_TYPE_LABEL[s.type];
  return (
    <Document title={`${branding.name} - ${title} - ${s.serialNo}`} author={branding.name} subject={title} creator="School ERP" producer="School ERP" language="en-IN">
      <LetterheadPage branding={branding} title={title} reference={s.serialNo} generatedAt={generatedAt}>
        {duplicate && <Text style={stamp}>DUPLICATE</Text>}
        <Text style={{ ...styles.paragraph, marginBottom: 10 }}>
          Certificate no. {s.serialNo} · Date of issue: {printDate(s.issuedOn)}
        </Text>
        {s.type === "BONAFIDE" && <BonafideBody s={s} />}
        {s.type === "CHARACTER" && <CharacterBody s={s} />}
        {s.type === "TRANSFER" && <TransferBody s={s} />}
        <View style={{ flexDirection: "row", justifyContent: "space-between", marginTop: 18 }}>
          <SignatureLine label="Prepared by" />
          <SignatureLine label="Principal" />
        </View>
        <Text style={{ ...styles.paragraph, fontSize: 8.5, marginTop: 14 }}>
          {verifyAt
            ? `Verification code: ${verificationCode}. Check it at ${verifyAt} or ask the school office.`
            : `Verification code: ${verificationCode}. The school office can confirm this certificate with this code.`}
        </Text>
      </LetterheadPage>
    </Document>
  );
}
