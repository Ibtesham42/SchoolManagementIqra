import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getAuthContext, homePath } from "@/lib/auth/context";
import { getSchoolName } from "@/modules/settings/settings.public";
import { AuthCard } from "@/components/erp/auth-card";
import { LoginForm } from "@/app/(auth)/login/login-form";

export const metadata: Metadata = { title: "Admin login", robots: { index: false } };

/**
 * Staff sign-in. Same form, action, lockout and rate limits as /login: one authentication system, two entrances. The
 * account decides where it lands, so a parent or student who signs in here still goes to /portal, never the ERP.
 */
export default async function AdminLoginPage() {
  const signedIn = await getAuthContext().catch(() => null); // database unreachable → still show the form
  if (signedIn) redirect(homePath(signedIn));
  return (
    <AuthCard staff eyebrow={await getSchoolName()} title="Admin login" description="For school staff and administrators">
      <LoginForm audience="staff" />
      <p className="mt-2 grid border-t pt-2 text-center text-sm">
        <Link href="/login" className="inline-flex min-h-11 items-center justify-center text-primary underline-offset-4 hover:underline">
          Parent or student? Sign in here
        </Link>
        <Link href="/" className="inline-flex min-h-11 items-center justify-center text-primary underline-offset-4 hover:underline">
          Back to the school website
        </Link>
      </p>
    </AuthCard>
  );
}
