import type { Metadata } from "next";
import { PostDetailPage, postMetadata } from "../../post-views";

type Props = { params: Promise<{ slug: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  return postMetadata("NOTICE", (await params).slug);
}

/** Phase 8C-M2 — one published item at /notices/<slug>; drafts, expired and unknown slugs answer 404. */
export default async function NoticesDetailPage({ params }: Props) {
  return <PostDetailPage kind="NOTICE" slug={(await params).slug} />;
}
