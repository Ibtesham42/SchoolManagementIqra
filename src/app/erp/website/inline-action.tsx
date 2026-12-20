"use client";

import { useActionState, type ReactNode } from "react";
import { SubmitButton } from "@/components/erp/form";
import { initialState, type ActionState } from "@/lib/action-state";

/**
 * Phase 8B-M3 — one-click action (move up / down, publish, archive): hidden fields + a button, result announced beside
 * it. Works without JavaScript (plain form post to the server action). Destructive actions use ConfirmAction instead.
 */
export function InlineAction({
  action,
  fields,
  children,
  label,
  variant = "outline",
  size = "default",
}: {
  action: (prev: ActionState, fd: FormData) => Promise<ActionState>;
  fields: Record<string, string>;
  children: ReactNode;
  /** Accessible name when the button shows only an icon. */
  label?: string;
  variant?: "default" | "outline" | "secondary" | "ghost";
  size?: "default" | "icon";
}) {
  const [state, run] = useActionState(action, initialState);
  return (
    <form action={run} className="inline-flex flex-wrap items-center gap-2">
      {Object.entries(fields).map(([k, val]) => (
        <input key={k} type="hidden" name={k} value={val} />
      ))}
      <SubmitButton variant={variant} size={size} aria-label={label} title={label}>
        {children}
      </SubmitButton>
      {state.error && (
        <span role="alert" className="text-sm text-destructive">
          {state.error}
        </span>
      )}
      {state.ok && state.message && (
        <span role="status" className="text-sm text-muted-foreground">
          {state.message}
        </span>
      )}
    </form>
  );
}
