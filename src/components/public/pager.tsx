import Link from "next/link";

const LINK = "inline-flex min-h-11 items-center rounded-md border px-4 font-medium hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none";

/** Pure: the `?page=` value of a public listing — an integer 1…500, anything else is page 1. */
export function parsePublicPage(raw: string | string[] | undefined): number {
  const v = Array.isArray(raw) ? raw[0] : raw;
  if (v === undefined || !/^[1-9][0-9]{0,2}$/.test(v)) return 1;
  const n = Number(v);
  return n <= 500 ? n : 1;
}

/** Phase 8C-M2 — "Newer / Older" links for a public listing (plain links, no JavaScript). */
export function Pager({ basePath, page, hasMore }: { basePath: string; page: number; hasMore: boolean }) {
  if (page <= 1 && !hasMore) return null;
  const href = (p: number) => (p <= 1 ? basePath : `${basePath}?page=${p}`);
  return (
    <nav aria-label="Pages" className="flex flex-wrap items-center justify-between gap-3">
      {page > 1 ? (
        <Link href={href(page - 1)} className={LINK} rel="prev">
          Newer
        </Link>
      ) : (
        <span />
      )}
      <span className="text-sm text-muted-foreground">Page {page}</span>
      {hasMore ? (
        <Link href={href(page + 1)} className={LINK} rel="next">
          Older
        </Link>
      ) : (
        <span />
      )}
    </nav>
  );
}
