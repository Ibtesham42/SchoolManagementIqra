"use client";

import { useActionState } from "react";
import { MessageCircleQuestion } from "lucide-react";
import { SubmitButton } from "@/components/erp/form";
import { Label } from "@/components/ui/label";
import { askAssistantAction, type AssistantFormState } from "./actions";

const MESSAGES = {
  disabled: "The assistant is not available at the moment. Please contact the school office.",
  rate_limited: "Too many questions have been sent from this connection. Please wait a few minutes and try again.",
  unavailable: "The assistant could not answer just now. Please try again in a few minutes.",
} as const;

/**
 * Phase 9-M2 — ask the school assistant. A plain form post to the server action, so it works without JavaScript; the
 * answer appears in a live region. The answer is plain text (never rendered as HTML).
 */
export function AssistantForm({ maxLength }: { maxLength: number }) {
  const [state, action] = useActionState<AssistantFormState, FormData>(askAssistantAction, {});
  const o = state.outcome;
  return (
    <div className="grid gap-4">
      <form key={state.at ?? 0} action={action} className="grid gap-3">
        <Label htmlFor="assistant-question">Your question</Label>
        <textarea
          id="assistant-question"
          name="question"
          required
          maxLength={maxLength}
          rows={3}
          defaultValue={o?.status === "rate_limited" || o?.status === "unavailable" ? state.question : undefined}
          aria-describedby="assistant-hint"
          className="min-h-24 w-full rounded-lg border border-input bg-background px-3 py-2 text-base sm:text-sm"
        />
        <p id="assistant-hint" className="text-sm text-muted-foreground">
          Please don&apos;t include names, phone numbers or other personal details.
        </p>
        <div>
          <SubmitButton>Ask</SubmitButton>
        </div>
      </form>
      <div aria-live="polite" className="grid gap-2">
        {state.question && o?.status === "ok" && (
          <div className="rounded-xl border bg-card p-4">
            <p className="text-sm text-muted-foreground">You asked: {state.question}</p>
            <p className="mt-2 flex items-start gap-2 whitespace-pre-line">
              <MessageCircleQuestion aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-primary" />
              <span>{o.text}</span>
            </p>
          </div>
        )}
        {o && o.status !== "ok" && (
          <p role="alert" className="rounded-md border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive">
            {MESSAGES[o.status]}
          </p>
        )}
      </div>
    </div>
  );
}
