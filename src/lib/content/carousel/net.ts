/**
 * The only door of package B to the outside web: every URL goes through `safeFetch` (SSRF guard, limits). Tests inject a
 * fake DNS / transport with `setTestNet` (NODE_ENV=test only) — no real network in tests.
 */
import { safeFetch, SafeFetchError, SAFE_FETCH_USER_AGENT, type Resolver, type Transport, type SafeFetchOptions, type SafeFetchResult } from "@/lib/safe-fetch";

let testNet: { resolver?: Resolver; transport?: Transport } | null = null;
export function setTestNet(n: { resolver?: Resolver; transport?: Transport } | null) {
  if (n && process.env.NODE_ENV !== "test") throw new Error("setTestNet только при NODE_ENV=test");
  testNet = n;
}

export const HTML_ACCEPT = /^text\/html|^application\/xhtml/iu;
export const IMAGE_ACCEPT = /^image\/(?:jpeg|png|webp)/iu;

export function fetchWeb(url: string, opts: SafeFetchOptions = {}): Promise<SafeFetchResult> {
  return safeFetch(url, { timeoutMs: 10_000, ...opts, ...(testNet ?? {}) });
}
export { SafeFetchError, SAFE_FETCH_USER_AGENT };

/** Human text for any failure of a fetch (never an internal message). */
export function fetchErrorText(e: unknown): string {
  if (e instanceof SafeFetchError) return e.userText;
  return "Не удалось открыть страницу.";
}

/** Minimal robots.txt check (User-agent groups, Allow / Disallow with * and $). `agent` is matched by substring, `*` is the fallback. */
export function robotsAllows(robots: string, path: string, agent: string): boolean {
  const groups: { agents: string[]; rules: { allow: boolean; pattern: string }[] }[] = [];
  let cur: (typeof groups)[number] | null = null, lastWasAgent = false;
  for (const raw of robots.split(/\r?\n/u)) {
    const line = raw.replace(/#.*$/u, "").trim();
    const m = /^([A-Za-z-]+)\s*:\s*(.*)$/u.exec(line);
    if (!m) continue;
    const key = m[1]!.toLowerCase(), val = m[2]!.trim();
    if (key === "user-agent") { if (!cur || !lastWasAgent) { cur = { agents: [], rules: [] }; groups.push(cur); } cur.agents.push(val.toLowerCase()); lastWasAgent = true; continue; }
    lastWasAgent = false;
    if (cur && (key === "allow" || key === "disallow")) cur.rules.push({ allow: key === "allow", pattern: val });
  }
  const a = agent.toLowerCase();
  const own = groups.filter((g) => g.agents.some((x) => x !== "*" && a.includes(x)));
  const use = own.length ? own : groups.filter((g) => g.agents.includes("*"));
  let best: { allow: boolean; len: number } | null = null;
  for (const g of use) for (const r of g.rules) {
    if (!r.pattern) continue;
    const re = new RegExp(`^${r.pattern.replace(/[.+?^${}()|[\]\\]/gu, "\\$&").replace(/\*/gu, ".*").replace(/\\\$$/u, "$")}`, "u");
    if (re.test(path) && (!best || r.pattern.length > best.len || (r.pattern.length === best.len && r.allow))) best = { allow: r.allow, len: r.pattern.length };
  }
  return best ? best.allow : true;
}
export { SAFE_FETCH_USER_AGENT as USER_AGENT };
