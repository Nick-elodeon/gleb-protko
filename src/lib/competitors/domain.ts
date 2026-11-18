/** Domains of advertisers: one canonical form for the SERP, Auction Insights and the competitor card. */

/** `https://WWW.Example.lv/path?x` → `example.lv`; «Example.lv» → `example.lv`; garbage → `""`. */
export function normalizeDomain(input: string): string {
  let s = String(input ?? "").trim().toLowerCase();
  if (!s) return "";
  s = s.replace(/^[a-z][a-z0-9+.-]*:\/\//, "");
  s = s.split(/[/?#\s]/)[0] ?? "";
  s = s.replace(/^[^@]*@/, "").replace(/:\d+$/, "").replace(/^www\d?\./, "").replace(/\.+$/, "");
  if (!/^[a-z0-9À-￿]([a-z0-9À-￿.-]*[a-z0-9À-￿])?$/.test(s) || !s.includes(".")) return "";
  return s.length > 253 ? "" : s;
}

/** `sub.example.lv` belongs to `example.lv`. */
export const domainMatches = (domain: string, base: string): boolean => !!domain && !!base && (domain === base || domain.endsWith(`.${base}`));

/** The registered base among `bases` that `domain` belongs to (longest wins), or null. */
export function matchBase(domain: string, bases: Iterable<string>): string | null {
  let best: string | null = null;
  for (const b of bases) if (domainMatches(domain, b) && (!best || b.length > best.length)) best = b;
  return best;
}
