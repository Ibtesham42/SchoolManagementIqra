import type { Metadata } from "next";
import { PostDetailPage, postMetadata } from "../../post-views";

type Props = { params: Promise<{ slug: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  return postMetadata("NEWS", (await params).slug);
}

/** Phase 8C-M2 — one published item at /news/<slug>; drafts, expired and unknown slugs answer 404. */
export default async function NewsDetailPage({ params }: Props) {
  return <PostDetailPage kind="NEWS" slug={(await params).slug} />;
}
