import Link from "next/link";
import { ArrowLeft } from "lucide-react";

export function BackLink({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <Link href={href} className="inline-flex min-h-11 items-center gap-1 justify-self-start text-sm underline pointer-fine:min-h-9">
      <ArrowLeft className="size-4" aria-hidden="true" /> {children}
    </Link>
  );
}
