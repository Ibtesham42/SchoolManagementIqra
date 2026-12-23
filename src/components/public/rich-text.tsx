import { Fragment, type ReactNode } from "react";
import Link from "next/link";
import { parseRichText, type Inline } from "@/lib/rich-text";

/**
 * Phase 8B-M1 (P8-O1) — renders CMS text markup as React elements. No HTML string is ever produced or injected:
 * every piece of text is a React text node (escaped by React), links are pre-validated by the parser.
 */
export function RichText({ text, className }: { text: string; className?: string }) {
  const blocks = parseRichText(text);
  if (blocks.length === 0) return null;
  return (
    <div className={className ?? "grid max-w-prose grid-cols-1 gap-4 text-[1.0625rem] leading-relaxed break-words"}>
      {blocks.map((b, i) => {
        switch (b.t) {
          case "h2":
            return (
              <h2 key={i} className="mt-3 text-2xl font-bold text-primary first:mt-0">
                {inlines(b.c)}
              </h2>
            );
          case "h3":
            return (
              <h3 key={i} className="mt-1 text-lg font-semibold first:mt-0">
                {inlines(b.c)}
              </h3>
            );
          case "ul":
            return (
              <ul key={i} className="ml-5 list-disc space-y-1">
                {b.items.map((it, j) => (
                  <li key={j}>{inlines(it)}</li>
                ))}
              </ul>
            );
          case "ol":
            return (
              <ol key={i} className="ml-5 list-decimal space-y-1">
                {b.items.map((it, j) => (
                  <li key={j}>{inlines(it)}</li>
                ))}
              </ol>
            );
          default:
            return <p key={i}>{inlines(b.c)}</p>;
        }
      })}
    </div>
  );
}

function inlines(nodes: Inline[]): ReactNode {
  return nodes.map((n, i) => {
    switch (n.t) {
      case "text":
        return <Fragment key={i}>{n.v}</Fragment>;
      case "br":
        return <br key={i} />;
      case "strong":
        return <strong key={i}>{inlines(n.c)}</strong>;
      case "em":
        return <em key={i}>{inlines(n.c)}</em>;
      case "link":
        return n.external ? (
          <a key={i} href={n.href} rel="noopener noreferrer nofollow" className="text-primary underline underline-offset-4">
            {inlines(n.c)}
          </a>
        ) : (
          <Link key={i} href={n.href} className="text-primary underline underline-offset-4">
            {inlines(n.c)}
          </Link>
        );
    }
  });
}
