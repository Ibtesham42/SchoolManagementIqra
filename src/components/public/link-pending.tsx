"use client";

import { useLinkStatus } from "next/link";

/** Inside a link: a small ring while its page is on the way (only after a short wait, so quick pages show nothing). */
export function LinkPending() {
  const { pending } = useLinkStatus();
  return pending ? <span aria-hidden="true" className="link-pending ml-2 inline-block size-3.5 shrink-0 rounded-full border-2 border-current border-t-transparent" /> : null;
}
