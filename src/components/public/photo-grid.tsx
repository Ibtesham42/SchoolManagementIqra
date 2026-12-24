"use client";

import { useEffect, useRef, useState, type MouseEvent, type PointerEvent } from "react";
import { ChevronLeft, ChevronRight, X } from "lucide-react";
import { SiteImage } from "./site-image";

export type Photo = { src: string; alt: string; caption: string | null };

const CONTROL = "inline-flex size-12 shrink-0 items-center justify-center rounded-full bg-black/55 text-white hover:bg-black/80 disabled:invisible focus-visible:ring-3 focus-visible:ring-white focus-visible:outline-none";
/** A sideways move of at least this many pixels (and more sideways than up or down) turns the page. */
const SWIPE = 45;

/** Pure: what a finger movement means. */
export function swipeStep(dx: number, dy: number): -1 | 0 | 1 {
  if (Math.abs(dx) < SWIPE || Math.abs(dx) < Math.abs(dy) * 1.5) return 0;
  return dx < 0 ? 1 : -1;
}

/**
 * The photos of a published album. Each is a plain link to the photo; with JavaScript it opens in a viewer instead: next and
 * previous buttons, arrow keys, swipe, Escape. The viewer is a native modal <dialog>, so focus stays inside it and returns
 * to the photo that was opened.
 */
export function PhotoGrid({ photos }: { photos: Photo[] }) {
  const [at, setAt] = useState<number | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const start = useRef<{ x: number; y: number } | null>(null);
  const isOpen = at !== null;

  useEffect(() => {
    const d = dialog.current;
    if (isOpen && d && !d.open) d.showModal();
    document.documentElement.style.overflow = isOpen ? "hidden" : "";
    return () => {
      document.documentElement.style.overflow = "";
    };
  }, [isOpen]);

  if (photos.length === 0) return <p className="text-lg">This album has no photos yet.</p>;

  const step = (by: number) => setAt((i) => (i === null ? i : Math.min(photos.length - 1, Math.max(0, i + by))));
  const open = (e: MouseEvent, i: number) => {
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return; // new tab, download … as the browser does
    e.preventDefault();
    setAt(i);
  };
  const onUp = (e: PointerEvent) => {
    const s = start.current;
    start.current = null;
    if (s && e.pointerType !== "mouse") step(swipeStep(e.clientX - s.x, e.clientY - s.y));
  };
  const photo = at === null ? null : photos[at]!;

  return (
    <>
      <ul className="grid grid-cols-2 gap-2 sm:gap-3 lg:grid-cols-4">
        {photos.map((p, i) => (
          <li key={`${i}-${p.src}`} className={i === 0 ? "col-span-2 lg:row-span-2" : undefined}>
            <figure className="flex h-full flex-col">
              <a href={p.src} onClick={(e) => open(e, i)} className="block grow focus-visible:ring-3 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:outline-none">
                <SiteImage src={p.src} alt={p.alt} priority={i === 0} sizes={i === 0 ? "(min-width: 1024px) 36rem, 100vw" : "(min-width: 1024px) 18rem, 50vw"} className={`w-full object-cover ${i === 0 ? "aspect-[4/3] lg:h-full" : "aspect-[4/3]"}`} />
              </a>
              {p.caption && <figcaption className="py-1.5 text-sm break-words text-muted-foreground">{p.caption}</figcaption>}
            </figure>
          </li>
        ))}
      </ul>
      <dialog
        ref={dialog}
        aria-label="Photo viewer"
        onClose={() => setAt(null)}
        onKeyDown={(e) => {
          if (e.key === "ArrowRight") step(1);
          if (e.key === "ArrowLeft") step(-1);
        }}
        className="m-0 h-dvh max-h-none w-screen max-w-none bg-[#101418] p-0 text-white backdrop:bg-black"
      >
        {photo && at !== null && (
          <div className="flex h-full flex-col">
            <div className="flex items-center justify-between gap-3 p-2 pl-4">
              <p aria-live="polite">
                Photo {at + 1} of {photos.length}
              </p>
              <button type="button" onClick={() => dialog.current?.close()} className={CONTROL}>
                <X aria-hidden="true" className="size-6" />
                <span className="sr-only">Close</span>
              </button>
            </div>
            <div
              className="relative min-h-0 flex-1 touch-pan-y touch-pinch-zoom select-none"
              onPointerDown={(e) => {
                start.current = e.isPrimary ? { x: e.clientX, y: e.clientY } : null;
              }}
              onPointerUp={onUp}
              onPointerCancel={() => {
                start.current = null;
              }}
            >
              <SiteImage key={photo.src} src={photo.src} alt={photo.alt} priority sizes="100vw" className="size-full object-contain" />
              <button type="button" disabled={at === 0} onClick={() => step(-1)} className={`${CONTROL} absolute top-1/2 left-2 -translate-y-1/2`}>
                <ChevronLeft aria-hidden="true" className="size-7" />
                <span className="sr-only">Previous photo</span>
              </button>
              <button type="button" disabled={at === photos.length - 1} onClick={() => step(1)} className={`${CONTROL} absolute top-1/2 right-2 -translate-y-1/2`}>
                <ChevronRight aria-hidden="true" className="size-7" />
                <span className="sr-only">Next photo</span>
              </button>
            </div>
            <p className="max-h-[30dvh] min-h-14 overflow-y-auto px-4 py-3 text-center break-words">{photo.caption}</p>
          </div>
        )}
      </dialog>
    </>
  );
}
