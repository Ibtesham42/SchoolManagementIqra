import type { Metadata } from "next";
import { PostDetailPage, postMetadata } from "../../post-views";

type Props = { params: Promise<{ slug: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  return postMetadata("EVENT", (await params).slug);
}

/** Phase 8C-M2 — one published item at /events/<slug>; drafts, expired and unknown slugs answer 404. */
export default async function EventsDetailPage({ params }: Props) {
  return <PostDetailPage kind="EVENT" slug={(await params).slug} />;
}
