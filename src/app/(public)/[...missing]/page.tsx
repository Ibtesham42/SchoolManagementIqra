import type { Metadata } from "next";
import { notFound } from "next/navigation";

export const metadata: Metadata = { title: "Page not found", robots: { index: false } };

/** Any address that is not a page: the 404 inside the website frame, so the menu is still there. */
export default function MissingPage() {
  notFound();
}
