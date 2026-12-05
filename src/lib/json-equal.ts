/**
 * Key-order-insensitive JSON comparison for change detection ("did this field change?").
 *
 * Postgres `jsonb` does not keep object key order — it stores keys shortest first — so a value read back from a
 * jsonb column (an address, an emergency contact, a qualification list, ID formats) can serialize differently from
 * the same value as the user submitted it. Comparing `JSON.stringify` output then reports unchanged data as changed:
 * spurious field names in the audit log, version bumps and audit rows for saves that changed nothing.
 *
 * Same semantics as `JSON.stringify` otherwise: `toJSON` (Date, Decimal) applies first, `undefined` object members
 * are dropped, array order matters.
 */
export function canonicalJson(value: unknown): string {
  return (
    JSON.stringify(value, (_key, v: unknown) =>
      v !== null && typeof v === "object" && !Array.isArray(v)
        ? Object.fromEntries(Object.entries(v as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
        : v,
    ) ?? "undefined"
  );
}

/** True when both values serialize to the same JSON, ignoring object key order. */
export function jsonEqual(a: unknown, b: unknown): boolean {
  return canonicalJson(a) === canonicalJson(b);
}
