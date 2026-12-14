import { describe, expect, it } from "vitest";
import { prepareDestination } from "next/dist/shared/lib/router/utils/prepare-destination";
import nextConfig from "../next.config";

/** Так Next обходит `redirects()`: `prepareDestination` без добавления params, query исходной ссылки + query назначения. */
async function follow(path: string, search = ""): Promise<{ status: number; to: string } | null> {
  const rules = (await nextConfig.redirects!()) as { source: string; destination: string; permanent: boolean }[];
  const r = rules.find((x) => x.source === path);
  if (!r) return null;
  const query: Record<string, string> = Object.fromEntries(new URLSearchParams(search));
  const { parsedDestination } = prepareDestination({ appendParamsToQuery: false, destination: r.destination, params: {}, query });
  const qs = new URLSearchParams(parsedDestination.query as Record<string, string>).toString();
  return { status: r.permanent ? 308 : 307, to: parsedDestination.pathname + (qs ? `?${qs}` : "") };
}

describe("редиректы §3.4 фаза A", () => {
  const table: [string, string, string][] = [
    ["/crm", "/inbox", ""],
    ["/ads/ads", "/ads", ""],
    ["/lab/content-ab", "/lab", "type=content"],
    ["/content", "/content/plan", ""],
    ["/content/posts", "/content/library", ""],
    ["/content/calendar", "/content/plan", "view=calendar"],
    ["/content/approvals", "/", "f=content"],
    ["/marketing/assistant", "/marketing", ""],
    ["/ads/history", "/autopilot", "f=ads"],
  ];
  it.each(table)("%s → %s: 307 без query", async (from, path, own) => {
    const r = await follow(from);
    expect(r?.status).toBe(307);
    const [p, q = ""] = r!.to.split("?");
    expect(p).toBe(path);
    expect(q).toBe(own);
  });
  it.each(table)("%s сохраняет query исходной ссылки", async (from, path, own) => {
    const r = await follow(from, "month=2026-11&x=%D0%B0");
    const u = new URL(r!.to, "http://x");
    expect(u.pathname).toBe(path);
    expect(u.searchParams.get("month")).toBe("2026-11");
    expect(u.searchParams.get("x")).toBe("а");
    for (const [k, v] of new URLSearchParams(own)) expect(u.searchParams.get(k)).toBe(v);
  });
  it("/content/calendar?view=week: исходный view не затирает назначение", async () => {
    const u = new URL((await follow("/content/calendar", "view=week"))!.to, "http://x");
    expect(u.searchParams.get("view")).toBe("calendar");
  });
  it("/decisions никогда не редиректится (ссылки ?open= живут в Telegram)", async () => {
    const rules = (await nextConfig.redirects!()) as { source: string }[];
    expect(rules.some((r) => r.source === "/decisions" || r.source.startsWith("/decisions/"))).toBe(false);
  });
  it("источники не повторяются и ни один не ведёт на себя", async () => {
    const rules = (await nextConfig.redirects!()) as { source: string; destination: string }[];
    expect(new Set(rules.map((r) => r.source)).size).toBe(rules.length);
    for (const r of rules) expect(r.destination.split("?")[0]).not.toBe(r.source);
  });
});
