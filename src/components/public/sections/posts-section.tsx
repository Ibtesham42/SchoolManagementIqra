import Link from "next/link";
import { PostList, type PostListItem } from "../post-list";
import { SectionShell } from "./section-shell";

/** Latest notices / news / events. Empty → a short line (never invented items). */
export function PostsSection({ heading, label, posts, moreHref, emptyText }: { heading?: string; label: string; posts: PostListItem[]; moreHref: string; emptyText: string }) {
  return (
    <SectionShell heading={heading} label={label}>
      <PostList items={posts} emptyText={emptyText} />
      <p>
        <Link href={moreHref} className="inline-flex min-h-11 items-center rounded-sm font-medium text-primary underline underline-offset-4 focus-visible:ring-3 focus-visible:ring-ring focus-visible:outline-none">
          See all {label.toLowerCase()}
        </Link>
      </p>
    </SectionShell>
  );
}
