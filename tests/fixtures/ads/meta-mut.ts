/**
 * Fake Meta Marketing API with state (M3-13 fixtures): GET /{id}?fields=… answers the current object, POST /{id} applies `status` /
 * `daily_budget`. Faults on the NEXT write: `timeout` (network error, nothing applied), `apply_then_timeout` (applied, the answer is
 * lost), `500`, `429`, `400`. Every call is recorded (no real token, no real network: installed with `setMetaFetch`).
 * The shapes follow the public Graph API reference for campaign / adset / ad nodes (`status`, `daily_budget` in minor units,
 * `execution_options=["validate_only"]`) [П: to be re-recorded on the sandbox ad account before live use].
 */
export type Obj = { id: string; level: "campaign" | "adset" | "ad"; status: string; daily_budget?: string; lifetime_budget?: string; bid_strategy?: string; optimization_goal?: string; targeting?: unknown; creative?: { id: string } };
export type Fault = "timeout" | "apply_then_timeout" | "500" | "429" | "400";
export type Recorded = { method: string; path: string; params: Record<string, string> };

export function metaMutServer(objects: Obj[]) {
  const state = new Map(objects.map((o) => [o.id, { ...o }]));
  const calls: Recorded[] = [];
  let fault: Fault | null = null;
  let readFault: "timeout" | null = null;
  const posts = () => calls.filter((c) => c.method === "POST");
  const json = (body: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
  const fetch = async (input: URL | string | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input : input.url);
    const method = init?.method ?? "GET";
    const params: Record<string, string> = {};
    url.searchParams.forEach((v, k) => { params[k] = v; });
    if (method === "POST" && init?.body instanceof URLSearchParams) init.body.forEach((v, k) => { params[k] = v; });
    const path = url.pathname.replace(/^\/v[\d.]+\//, "");
    calls.push({ method, path, params });
    const o = state.get(path);
    if (method === "GET") {
      if (readFault === "timeout") { readFault = null; throw new TypeError("fetch failed: timeout"); }
      if (!o) return json({ error: { message: "Unsupported get request. Object does not exist", code: 100, error_subcode: 33 } }, 400);
      const { level: _l, ...rest } = o;
      return json(rest);
    }
    if (!o) return json({ error: { message: "Object does not exist", code: 100, error_subcode: 33 } }, 400);
    const f = fault; fault = null;
    if (f === "timeout") throw new TypeError("fetch failed: socket hang up");
    if (f === "500") return json({ error: { message: "An unknown error occurred", code: 1, is_transient: true } }, 500);
    if (f === "429") return json({ error: { message: "User request limit reached", code: 17 } }, 400);
    if (f === "400") return json({ error: { message: "Invalid parameter (daily_budget too low)", code: 100 } }, 400);
    const validateOnly = (params.execution_options ?? "").includes("validate_only");
    if (!validateOnly) {
      if (params.status) o.status = params.status;
      if (params.daily_budget) o.daily_budget = params.daily_budget;
    }
    if (f === "apply_then_timeout") throw new TypeError("fetch failed: connection reset after write");
    return json({ success: true }, 200, { "x-fb-trace-id": `trace-${calls.length}` });
  };
  return {
    fetch: fetch as unknown as typeof globalThis.fetch, calls, posts, state,
    failNextWrite: (f: Fault) => { fault = f; },
    failNextRead: () => { readFault = "timeout"; },
    /** Somebody changes the object in the cabinet by hand. */
    edit: (id: string, patch: Partial<Obj>) => Object.assign(state.get(id)!, patch),
  };
}
