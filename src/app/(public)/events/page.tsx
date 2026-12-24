import { parsePublicPage } from "@/components/public/pager";
import { PostListingPage } from "../post-views";
import { publicMetadata } from "../page-meta";

export const generateMetadata = () => publicMetadata({ path: "/events", title: "Events" });

/** Phase 8C-M2 — public /events (published only, 12 per page). */
export default async function EventsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { page } = await searchParams;
  return <PostListingPage kind="EVENT" page={parsePublicPage(page)} />;
}
