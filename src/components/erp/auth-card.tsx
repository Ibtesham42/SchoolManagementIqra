import type { ReactNode } from "react";
import { GraduationCap } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

/**
 * Frame of the sign-in, forgot-password and reset-password screens. Family screens wear the public website's colours;
 * `staff` uses the ERP's own theme and navy panel, so the two entrances are not confused.
 */
export function AuthCard({ eyebrow, title, description, staff = false, children }: { eyebrow?: string; title: string; description?: string; staff?: boolean; children: ReactNode }) {
  if (staff) {
    return (
      <main className="erp grid min-h-dvh grid-rows-[auto_1fr] bg-background text-foreground lg:grid-cols-[2fr_3fr] lg:grid-rows-1">
        <div className="erp-side flex items-center gap-3 bg-background px-6 py-5 text-foreground lg:flex-col lg:items-start lg:justify-end lg:gap-6 lg:p-12">
          <span className="grid size-11 shrink-0 place-items-center rounded-xl bg-erp-mark text-slate-900 lg:size-14">
            <GraduationCap className="size-6 lg:size-8" aria-hidden="true" />
          </span>
          <p className="min-w-0">
            {eyebrow && <span className="block text-lg leading-tight font-semibold text-balance lg:text-4xl lg:tracking-tight">{eyebrow}</span>}
            <span className="text-sm text-muted-foreground lg:mt-3 lg:block lg:text-base">Staff area</span>
          </p>
        </div>
        <div className="flex justify-center px-6 py-8 sm:items-center">
          <div className="w-full max-w-sm">
            <h1 className="text-3xl font-semibold tracking-tight">{title}</h1>
            {description && <p className="mt-2 text-sm text-muted-foreground">{description}</p>}
            <div className="mt-8">{children}</div>
          </div>
        </div>
      </main>
    );
  }
  return (
    <main className="site flex min-h-dvh items-center justify-center bg-muted px-4 py-10">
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
