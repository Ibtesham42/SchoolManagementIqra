export type DateParts = { day: string; month: string; year: string; weekday: string };

/** Pure: the parts of a date in the school's time zone. */
export function dateParts(d: Date, timeZone: string): DateParts {
  const part = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-IN", { timeZone, ...o }).format(d);
  return { day: part({ day: "numeric" }), month: part({ month: "short" }), year: part({ year: "numeric" }), weekday: part({ weekday: "short" }) };
}

/** A leaf of the wall calendar: month on top, the day large. Decorative; the full date is written beside it. */
export function DateBlock({ parts, faded }: { parts: DateParts; faded?: boolean }) {
  return (
    <span aria-hidden="true" className="block w-16 shrink-0 border bg-background text-center leading-none text-foreground sm:w-20">
      <span className={`block py-1.5 text-sm font-semibold ${faded ? "bg-muted text-muted-foreground" : "bg-[#b4472f] text-white"}`}>{parts.month}</span>
      <span className="block pt-2.5 pb-0.5 font-display text-3xl font-bold sm:text-4xl">{parts.day}</span>
      <span className="block pb-2 text-xs text-muted-foreground">{parts.weekday}</span>
    </span>
  );
}
