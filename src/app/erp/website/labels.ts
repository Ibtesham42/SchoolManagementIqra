/** Phase 8B-M3 — labels for website content states (what a visitor sees now, not only the stored status). */
export type ContentState = "DRAFT" | "SCHEDULED" | "LIVE" | "EXPIRED" | "ARCHIVED";

export const STATE_LABEL: Record<ContentState, string> = { DRAFT: "Draft", SCHEDULED: "Scheduled", LIVE: "On the website", EXPIRED: "Ended", ARCHIVED: "Archived" };
export const KIND_LABEL = { NOTICE: "Notices", NEWS: "News", EVENT: "Events" } as const;
export const KIND_ONE = { NOTICE: "notice", NEWS: "news item", EVENT: "event" } as const;
export type PostKind = keyof typeof KIND_LABEL;

export function isPostKind(v: unknown): v is PostKind {
  return typeof v === "string" && Object.hasOwn(KIND_LABEL, v);
}

export function contentState(status: string, publishAt: Date | null, expiresAt: Date | null, now: Date = new Date()): ContentState {
  if (status === "ARCHIVED") return "ARCHIVED";
  if (status !== "PUBLISHED") return "DRAFT";
  if (publishAt && publishAt > now) return "SCHEDULED";
  if (expiresAt && expiresAt <= now) return "EXPIRED";
  return "LIVE";
}

export const kb = (bytes: number) => (bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`);
