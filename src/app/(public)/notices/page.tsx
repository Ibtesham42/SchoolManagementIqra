import type { Metadata } from "next";
import { parsePublicPage } from "@/components/public/pager";
import { PostListingPage } from "../post-views";

export const metadata: Metadata = { title: "Notices" };

/** Phase 8C-M2 — public /notices (published only, 12 per page). */
export default async function NoticesPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { page } = await searchParams;
  return <PostListingPage kind="NOTICE" page={parsePublicPage(page)} />;
}
