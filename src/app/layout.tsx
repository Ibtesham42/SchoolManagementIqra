import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import { siteUrl } from "@/lib/site-url";
import "./globals.css";
import "./site-fonts.css";

export const metadata: Metadata = {
  title: { default: "School", template: "%s · School" },
  metadataBase: new URL(siteUrl()),
  // A plain school building until the school's own logo is set (the public layout uses the logo).
  icons: { icon: `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><path fill="#b4472f" d="M16 3 31 13H1z"/><path fill="#14497a" d="M4 14h24v15H4z"/><path fill="#f4b223" d="M13 20h6v9h-6z"/></svg>')}` },
};

export const viewport: Viewport = { width: "device-width", initialScale: 1 };

/**
 * Every page renders per request. Required by the nonce-based Content-Security-Policy (src/proxy.ts):
 * a statically prerendered page can't carry the per-request nonce, so its scripts would be blocked.
 * It also guarantees authenticated/sensitive pages are never served from a shared cache.
 */
export const dynamic = "force-dynamic";

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className="font-sans">
      <body className="font-sans text-slate-900 antialiased">{children}</body>
    </html>
  );
}
