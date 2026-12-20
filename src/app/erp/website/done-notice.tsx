import { Alert, AlertDescription } from "@/components/ui/alert";

/**
 * Phase 8B-M3 fix (e2e 2026-12-16): the result of a status change (publish / schedule / archive / take off), shown from
 * `?done=<code>` after the action redirects back. The Publish / Archive control itself disappears when the status changes,
 * so a message kept in that control's own state was never seen. Unknown codes show nothing.
 */
export const DONE_MESSAGES = {
  published: "Published. It is on the website now.",
  scheduled: "Scheduled. It appears on the website at the chosen time.",
  archived: "Archived. It is no longer on the website.",
  unpublished: "Taken off the website. The draft is kept.",
} as const;
export type DoneCode = keyof typeof DONE_MESSAGES;

export function isDoneCode(v: unknown): v is DoneCode {
  return typeof v === "string" && Object.hasOwn(DONE_MESSAGES, v);
}

export function DoneNotice({ code }: { code: unknown }) {
  if (!isDoneCode(code)) return null;
  return (
    <Alert>
      <AlertDescription role="status">{DONE_MESSAGES[code]}</AlertDescription>
    </Alert>
  );
}
