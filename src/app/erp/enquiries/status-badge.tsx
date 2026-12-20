import { STATUS_LABEL, type EnquiryStatus } from "@/modules/enquiries/enquiries.rules";
import { Badge } from "@/components/ui/badge";

/** Phase 8C-M3 — an enquiry's status as text (never colour alone). */
export function StatusBadge({ status }: { status: EnquiryStatus }) {
  return <Badge variant={status === "NEW" ? "default" : status === "CONTACTED" ? "secondary" : "outline"}>{STATUS_LABEL[status]}</Badge>;
}
