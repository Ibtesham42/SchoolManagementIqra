import type { ReactNode } from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

/**
 * Centered card used by sign-in, forgot-password and reset-password screens. Family screens wear the public website's
 * colours; `staff` sits on the ERP's slate, so the two entrances are not confused.
 */
export function AuthCard({ eyebrow, title, description, staff = false, children }: { eyebrow?: string; title: string; description?: string; staff?: boolean; children: ReactNode }) {
  return (
    <main className={`flex min-h-dvh items-center justify-center px-4 py-10 ${staff ? "bg-slate-800 [--input:oklch(0.6_0.02_258)]" : "site bg-muted"}`}>
      <Card className="w-full max-w-sm">
        <CardHeader>
          {eyebrow && <p className="text-sm font-medium text-primary">{eyebrow}</p>}
          <CardTitle>
            <h1 className="text-2xl font-semibold">{title}</h1>
          </CardTitle>
          {description && <CardDescription>{description}</CardDescription>}
        </CardHeader>
        <CardContent>{children}</CardContent>
      </Card>
    </main>
  );
}
