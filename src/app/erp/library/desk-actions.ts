"use server";

import { revalidatePath } from "next/cache";
import type { z } from "zod";
import { requireAuth } from "@/lib/auth/context";
import { formString, fromError, fromZod, type ActionState } from "@/lib/action-state";
import type { AuthContext } from "@/lib/rbac/authorize";
import { blockBorrower, issueCopies, liftBlock, renewLoan, returnCopy, type ReturnResult } from "@/modules/library/desk.service";
import { postFine, settleFine, waiveFine } from "@/modules/library/fines.service";
import { blockSchema, fineRefSchema, issueSchema, liftBlockSchema, renewSchema, returnSchema, settleFineSchema, waiveFineSchema } from "@/modules/library/library.schemas";
import { librarySettingsFormSchema } from "@/modules/settings/settings.schemas";
import { updateLibrarySettings } from "@/modules/settings/settings.service";

/** Phase 7B-M3 / M4 desk, fines and rules actions: requireAuth → Zod → service → refresh. */
const refresh = () => revalidatePath("/erp/library", "layout");

async function run<S extends z.ZodType>(schema: S, raw: unknown, call: (ctx: AuthContext, data: z.output<S>) => Promise<string>): Promise<ActionState> {
  const ctx = await requireAuth();
  const parsed = schema.safeParse(raw);
  if (!parsed.success) return fromZod(parsed.error);
  try {
    const message = await call(ctx, parsed.data);
    refresh();
    return { ok: true, message };
  } catch (e) {
    return fromError(e);
  }
}

const money = (s: string) => `₹${s}`;

export async function issueAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  return run(issueSchema, { kind: formString(fd, "kind"), borrowerId: formString(fd, "borrowerId"), accessionNos: formString(fd, "accessionNos") }, async (ctx, d) => {
    const r = await issueCopies(ctx, d);
    return `${r.count} book${r.count === 1 ? "" : "s"} issued to ${r.borrower.name}. Due back ${r.dueOn}.`;
  });
}

export interface ReturnState extends ActionState {
  result?: ReturnResult;
}

export async function returnAction(_prev: ReturnState, fd: FormData): Promise<ReturnState> {
  const ctx = await requireAuth();
  const parsed = returnSchema.safeParse({ accessionNo: formString(fd, "accessionNo"), condition: formString(fd, "condition") || "OK", charge: formString(fd, "charge") });
  if (!parsed.success) return fromZod(parsed.error);
  try {
    const r = await returnCopy(ctx, parsed.data);
    refresh();
    const fines = r.fines.map((f) => `${f.kind === "OVERDUE" ? "late fine" : f.kind === "LOST" ? "lost-book charge" : "damage charge"} ${money(f.amount)}${f.status === "CHARGED" ? " (added to fees)" : " (open — see Fines)"}`);
    const late = r.daysLate > 0 ? ` ${r.daysLate} day${r.daysLate === 1 ? "" : "s"} late.` : "";
    return { ok: true, result: r, message: `${r.accessionNo} “${r.title}” returned.${late}${fines.length ? ` ${fines.join("; ")}.` : ""}` };
  } catch (e) {
    return fromError(e);
  }
}

export async function renewAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  return run(renewSchema, { loanId: formString(fd, "loanId"), version: formString(fd, "version") }, async (ctx, d) => `Renewed. Now due ${(await renewLoan(ctx, d)).dueOn}.`);
}

export async function blockAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  return run(blockSchema, { kind: formString(fd, "kind"), borrowerId: formString(fd, "borrowerId"), reason: formString(fd, "reason") }, async (ctx, d) => {
    await blockBorrower(ctx, d);
    return "Borrower blocked. They can't borrow or renew until the block is lifted.";
  });
}

export async function liftBlockAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  return run(liftBlockSchema, { blockId: formString(fd, "blockId"), version: formString(fd, "version"), reason: formString(fd, "reason") }, async (ctx, d) => {
    await liftBlock(ctx, d);
    return "Block lifted.";
  });
}

export async function postFineAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  return run(fineRefSchema, { fineId: formString(fd, "fineId"), version: formString(fd, "version") }, async (ctx, d) => {
    await postFine(ctx, d);
    return "Fine added to the student's next fee invoice.";
  });
}

export async function waiveFineAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  return run(waiveFineSchema, { fineId: formString(fd, "fineId"), version: formString(fd, "version"), reason: formString(fd, "reason") }, async (ctx, d) => {
    await waiveFine(ctx, d);
    return "Fine waived.";
  });
}

export async function settleFineAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  return run(settleFineSchema, { fineId: formString(fd, "fineId"), version: formString(fd, "version"), note: formString(fd, "note") }, async (ctx, d) => {
    await settleFine(ctx, d);
    return "Fine recorded as settled.";
  });
}

export async function librarySettingsAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const names = ["studentMaxOpen", "studentLoanDays", "studentRenewals", "staffMaxOpen", "staffLoanDays", "staffRenewals", "finePerDay", "graceDays", "fineCap", "staffFines"];
  return run(librarySettingsFormSchema, Object.fromEntries(names.map((n) => [n, formString(fd, n)])), async (ctx, d) => {
    await updateLibrarySettings(ctx, d);
    return "Library rules saved.";
  });
}
