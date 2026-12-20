/**
 * Phase 8A-M1 (ADR-052): the public verification page's address as printed on documents — host and path only
 * ("school.example.org/verify"), easy to type from paper. Undefined when APP_URL is missing or not a URL, so a
 * document then falls back to the office-only wording instead of printing a wrong address.
 */
export function verifyAddress(appUrl: string | undefined = process.env.APP_URL): string | undefined {
  if (!appUrl) return undefined;
  try {
    const u = new URL(appUrl);
    if (u.protocol !== "https:" && u.protocol !== "http:") return undefined;
    const base = `${u.host}${u.pathname.replace(/\/+$/, "")}`;
    return `${base}/verify`;
  } catch {
    return undefined;
  }
}
