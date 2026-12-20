/** Phase 8C-M3 — the result of an inbox action, shown from `?done=<code>` after the action redirects back. */
export const ENQUIRY_DONE = {
  "status-contacted": "Marked as contacted.",
  "status-closed": "Closed.",
  "status-new": "Marked as new.",
  assigned: "Assigned.",
  unassigned: "No longer assigned to anyone.",
  note: "Follow-up note saved.",
  unchanged: "Nothing changed.",
} as const;

export function enquiryDoneMessage(code: unknown): string | null {
  return typeof code === "string" && Object.hasOwn(ENQUIRY_DONE, code) ? ENQUIRY_DONE[code as keyof typeof ENQUIRY_DONE] : null;
}
