"use server";

import { randomBytes } from "node:crypto";
import { cookies } from "next/headers";
import { clientIpHash } from "@/lib/auth/context";
import { askAssistant, type AskOutcome } from "@/chatbot/public";

export type AssistantFormState = { outcome?: AskOutcome; question?: string; at?: number };

const VISITOR_COOKIE = "sa_vid";
const VISITOR_RE = /^[a-f0-9]{32}$/;

/** A random first-party id for the chat log (counts repeat visitors; linked to no account). Set on first question. */
async function visitorId(): Promise<string> {
  const jar = await cookies();
  const existing = jar.get(VISITOR_COOKIE)?.value;
  if (existing && VISITOR_RE.test(existing)) return existing;
  const id = randomBytes(16).toString("hex");
  jar.set(VISITOR_COOKIE, id, { httpOnly: true, secure: (process.env.APP_URL ?? "").startsWith("https://"), sameSite: "lax", path: "/assistant", maxAge: 60 * 60 * 24 * 90 });
  return id;
}

/** Phase 9-M2 — the public assistant (POST only). Only the question field is read, capped before anything else. */
export async function askAssistantAction(_prev: AssistantFormState, fd: FormData): Promise<AssistantFormState> {
  const raw = fd.get("question");
  const question = typeof raw === "string" ? raw.slice(0, 1000) : "";
  let outcome: AskOutcome;
  try {
    outcome = await askAssistant(question, { ipHash: await clientIpHash(), visitorId: await visitorId() });
  } catch {
    outcome = { status: "unavailable" }; // never echo internals to a public page
  }
  return { outcome, question: question.slice(0, 500), at: Date.now() };
}
