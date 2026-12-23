"use server";

import { cookies, headers } from "next/headers";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { loginSchema, login } from "@/modules/identity/auth.service";
import { changeOwnPassword, changePasswordSchema } from "@/modules/identity/password.service";
import { clearSessionCookie, clientIpHash, getAuthContext, homePath, requireAuth, setSessionCookie } from "@/lib/auth/context";
import { revokeSession, sessionCookieName } from "@/lib/auth/session";
import { formString, fromError, type ActionState } from "@/lib/action-state";

export async function loginAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const parsed = loginSchema.safeParse({
    username: formString(formData, "username"),
    password: formString(formData, "password"),
    remember: formData.get("remember") === "on",
  });
  if (!parsed.success) return { error: "Enter your username and password." };

  let home = "/erp";
  try {
    const result = await login(parsed.data, {
      ipHash: await clientIpHash(),
      userAgent: (await headers()).get("user-agent") ?? undefined,
    });
    await setSessionCookie(result.token, result.expiresAt);
    home = result.home; // by account kind (ADR-045): /portal for parents and students, /erp for staff
  } catch (e) {
    return fromError(e);
  }
  redirect(home);
}

export async function changePasswordAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  // Shared by the ERP and the portal change-password pages (6A-M2).
  const ctx = await requireAuth({ allowPendingPasswordChange: true, allowPortal: true });
  const parsed = changePasswordSchema.safeParse({
    currentPassword: formString(formData, "currentPassword"),
    newPassword: formString(formData, "newPassword"),
    confirmPassword: formString(formData, "confirmPassword"),
  });
  if (!parsed.success) return { error: "Fill in all fields." };
  try {
    await changeOwnPassword(ctx, parsed.data);
  } catch (e) {
    return fromError(e);
  }
  // B5 (KI-052): the ERP layout was rendered while the change was pending (permission-based navigation
  // hidden). A redirect alone keeps that layout, so the user saw only Dashboard / My account until a
  // full reload. Re-render the ERP layout so the menu reflects the user's real permissions.
  const home = homePath({ ...ctx, mustChangePassword: false });
  revalidatePath(home, "layout");
  redirect(home);
}

/** Staff go back to /admin/login, families to /login. */
export async function logoutAction() {
  const ctx = await getAuthContext().catch(() => null);
  const token = (await cookies()).get(sessionCookieName())?.value;
  if (token) await revokeSession(token).catch(() => undefined);
  await clearSessionCookie();
  redirect(ctx && !ctx.portal ? "/admin/login" : "/login");
}
