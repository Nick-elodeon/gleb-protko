/**
 * Fake Google Ads REST (M3-13 fixtures): `googleAds:search` answers rows for campaign / ad_group / keyword, `*:mutate` records the
 * operations and applies status / amount_micros unless `validateOnly`. Shapes follow the public REST reference
 * (`customers/{cid}/campaigns:mutate`, `updateMask`, `validateOnly`, `partialFailure`) [П: re-record on a test account under a test MCC].
 */
export type GRec = { path: string; body: Record<string, unknown>; headers: Record<string, string> };
export function googleMutServer(o: { campaigns?: Record<string, { status: string; budget: string; micros: string; shared?: boolean }> } = {}) {
  const camps = o.campaigns ?? { "901": { status: "ENABLED", budget: "customers/1234567890/campaignBudgets/77", micros: "15000000" } };
  const calls: GRec[] = [];
  let fault: "500" | "429" | "timeout" | null = null;
  const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json", "request-id": `rq-${calls.length}` } });
  const fetch = async (input: URL | string | Request, init?: RequestInit): Promise<Response> => {
    const url = String(typeof input === "string" ? input : input instanceof URL ? input : input.url);
    const path = url.replace(/^https:\/\/googleads\.googleapis\.com\/v\d+\/customers\/\d+\//, "");
    const body = JSON.parse(String(init?.body ?? "{}"));
    calls.push({ path, body, headers: Object.fromEntries(Object.entries((init?.headers ?? {}) as Record<string, string>)) });
    if (path === "googleAds:search") {
      const m = String(body.query).match(/campaign\.id = (\d+)/);
      if (m) { const c = camps[m[1]]; return json({ results: c ? [{ campaign: { id: m[1], status: c.status, campaignBudget: c.budget }, campaignBudget: { amountMicros: c.micros, explicitlyShared: !!c.shared } }] : [] }); }
      return json({ results: [] });
    }
    const f = fault; fault = null;
    if (f === "timeout") throw new TypeError("fetch failed");
    if (f === "500") return json({ error: { code: 500, message: "Internal error", status: "INTERNAL" } }, 500);
    if (f === "429") return json({ error: { code: 429, message: "Too many requests", status: "RESOURCE_EXHAUSTED" } }, 429);
    const op = (body.operations as Record<string, Record<string, unknown>>[])[0];
    if (!body.validateOnly && op.update) {
      const rn = String(op.update.resourceName);
      const id = rn.split("/").pop()!;
      if (path === "campaigns:mutate" && camps[id]) camps[id].status = String(op.update.status);
      if (path === "campaignBudgets:mutate") for (const c of Object.values(camps)) if (c.budget === rn) c.micros = String(op.update.amountMicros);
    }
    return json({ results: [{ resourceName: String(op.update?.resourceName ?? "customers/1234567890/x/1") }] });
  };
  return { fetch: fetch as unknown as typeof globalThis.fetch, calls, camps, failNext: (f: "500" | "429" | "timeout") => { fault = f; } };
}
