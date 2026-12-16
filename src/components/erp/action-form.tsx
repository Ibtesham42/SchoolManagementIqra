"use client";

import { useActionState, useEffect, useRef, type ReactNode } from "react";
import { FormStatus, SubmitButton } from "./form";
import { initialState, type ActionState } from "@/lib/action-state";

/**
 * Generic inventory form: a server action + plain labelled fields from the page. Shows the result and, for invalid
 * input, each field's message (the fields are named exactly like the schema keys). Resets on success unless `keep`.
 */
export function ActionForm({
  action,
  submit,
  children,
  variant = "default",
  keep = false,
  className = "grid gap-3",
}: {
  action: (prev: ActionState, fd: FormData) => Promise<ActionState>;
  submit: string;
  children: ReactNode;
  variant?: "default" | "outline" | "destructive";
  keep?: boolean;
  className?: string;
}) {
  const [state, run] = useActionState(action, initialState);
  const ref = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (state.ok && !keep) ref.current?.reset();
  }, [state, keep]);
  const fieldErrors = Object.entries(state.fieldErrors ?? {});
  return (
    <form ref={ref} action={run} className={className}>
      {children}
      <SubmitButton variant={variant} className="w-full sm:w-fit">
        {submit}
      </SubmitButton>
      {fieldErrors.length > 0 && (
        <ul className="grid gap-0.5 text-sm text-destructive" aria-live="polite">
          {fieldErrors.map(([k, m]) => (
            <li key={k}>{m}</li>
          ))}
        </ul>
      )}
      <FormStatus state={state} />
    </form>
  );
}
