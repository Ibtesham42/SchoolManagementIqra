"use server";

import { clientIpHash } from "@/lib/auth/context";
import { verifyCodeSchema } from "@/modules/verification/verification.schemas";
import { verifyPublicCode, type VerifyOutcome } from "@/modules/verification/verification.service";

/** `code`: the caller's own input, returned so the field keeps showing what was checked (React resets the form). */
export type VerifyState = { outcome?: VerifyOutcome; fieldError?: string; checkedAt?: number; code?: string };

/** Phase 8A-M1 (ADR-052) — the public verification form. POST only; the code never travels in a URL. */
export async function verifyAction(_prev: VerifyState, formData: FormData): Promise<VerifyState> {
  const raw = formData.get("code");
  const input = typeof raw === "string" ? raw : "";
  const code = input.slice(0, 64);
  const parsed = verifyCodeSchema.safeParse({ code: input });
  if (!parsed.success) return { fieldError: parsed.error.issues[0]?.message ?? "Enter the code printed on the document.", code, checkedAt: Date.now() };
  try {
    return { outcome: await verifyPublicCode(parsed.data.code, await clientIpHash()), checkedAt: Date.now(), code };
  } catch {
    // Never echo internals to a public page.
    return { fieldError: "The check could not be completed just now. Please try again in a few minutes.", code, checkedAt: Date.now() };
  }
}
