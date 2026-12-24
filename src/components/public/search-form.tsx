import { Search } from "lucide-react";

/** Plain GET form to /search: works without JavaScript. `id` differs where two are on one page. */
export function SearchForm({ id, defaultValue, label = "Search the website" }: { id: string; defaultValue?: string; label?: string }) {
  return (
    <form action="/search" role="search" className="flex w-full max-w-xl">
      <label htmlFor={id} className="sr-only">
        {label}
      </label>
      <input
        id={id}
        name="q"
        type="search"
        maxLength={80}
        defaultValue={defaultValue}
        placeholder={label}
        enterKeyHint="search"
        className="h-12 min-w-0 flex-1 rounded-l-md border border-r-0 border-input bg-background px-3 text-base text-foreground focus-visible:ring-3 focus-visible:ring-ring focus-visible:outline-none"
      />
      <button type="submit" className="inline-flex h-12 shrink-0 items-center gap-2 rounded-r-md bg-primary px-4 font-semibold text-primary-foreground hover:bg-primary/90 focus-visible:ring-3 focus-visible:ring-ring focus-visible:outline-none">
        <Search aria-hidden="true" className="size-5" />
        <span className="sr-only sm:not-sr-only">Search</span>
      </button>
    </form>
  );
}
