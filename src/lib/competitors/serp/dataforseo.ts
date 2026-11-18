/**
 * DataForSEO adapter (M5-1; documentation: `04-competitors-fraud.md` §1.3–1.5, vendor pages in its sources). One call = one live snapshot
 * of the Google results for a keyword: `POST /v3/serp/google/organic/live/advanced` with Basic auth (login:password of the API, NOT the
 * site login). Items we read: `paid` (ads), `organic`, `local_pack`; everything else is ignored.
 *   - ad block top/bottom: DataForSEO marks a paid item by `rank_absolute`; ads above the first organic result are `ad_top`, the rest `ad_bottom`
 *     [П: no explicit top/bottom field was confirmed in the research; checked by the probe snapshot, L11];
 *   - the price of the call is `tasks[0].cost` in USD (we store millionths of a USD);
 *   - the location is a name («Riga,Latvia» by default, editable in the scanner settings) or a numeric `location_code` [П: exact name of the city to confirm].
 * ToS of the provider and the date it was read are kept in `serp_provider_registry` (`11` §7.3 п.2).
 */
import { jsonCall, IntegrationHttpError } from "@/lib/integrations/http";
import { normalizeDomain } from "../domain";
import type { ParsedSerpItem, SerpAuth, SerpProvider, SerpQuery, SerpResult } from "./types";

export const DATAFORSEO_BASE = "https://api.dataforseo.com";
const basic = (a: SerpAuth) => `Basic ${Buffer.from(`${a.login}:${a.password}`).toString("base64")}`;
const str = (v: unknown): string => (typeof v === "string" ? v : "");
const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);
type Item = Record<string, unknown>;

/** Pure: the provider's JSON → our items. Tolerates missing fields: a malformed item is dropped, not guessed. */
export function parseDataForSeo(raw: unknown): { items: ParsedSerpItem[]; hasAdBlock: boolean; costMicros: number } {
  const root = (raw ?? {}) as { tasks?: { cost?: number; result?: { items?: Item[] }[] }[] };
  const task = root.tasks?.[0];
  const costMicros = Math.round(num(task?.cost) * 1_000_000);
  const items: Item[] = task?.result?.[0]?.items ?? [];
  const firstOrganic = Math.min(...items.filter((i) => i.type === "organic").map((i) => num(i.rank_absolute) || Infinity), Infinity);
  const out: ParsedSerpItem[] = [];
  for (const it of items) {
    const type = str(it.type);
    const domain = normalizeDomain(str(it.domain) || str(it.url));
    if (!domain) continue;
    const base = { domain, title: str(it.title).slice(0, 300), description: str(it.description).slice(0, 600), displayUrl: (str(it.breadcrumb) || str(it.url)).slice(0, 300) };
    if (type === "paid") out.push({ ...base, block: num(it.rank_absolute) > 0 && num(it.rank_absolute) > firstOrganic ? "ad_bottom" : "ad_top", position: num(it.rank_group) || num(it.rank_absolute) || out.length + 1 });
    else if (type === "organic") out.push({ ...base, block: "organic", position: num(it.rank_group) || num(it.rank_absolute) || out.length + 1 });
    else if (type === "local_pack") out.push({ ...base, block: "local_pack", position: num(it.rank_group) || num(it.rank_absolute) || out.length + 1 });
  }
  return { items: out, hasAdBlock: out.some((i) => i.block === "ad_top" || i.block === "ad_bottom"), costMicros };
}

const body = (q: SerpQuery) => {
  const loc = /^\d+$/.test(q.location.trim()) ? { location_code: Number(q.location.trim()) } : { location_name: q.location };
  return [{ keyword: q.keyword, ...loc, language_code: q.lang, device: q.device, os: q.device === "mobile" ? "android" : "windows", depth: 10 }];
};

export const dataforseo: SerpProvider = {
  key: "dataforseo",
  label: "DataForSEO",
  tosUrl: "https://dataforseo.com/terms-of-service",
  // live advanced is priced per call (≈ $0.002 by the vendor page quoted in 04 §1.3 [вендор]); the real price comes back in the answer
  estCostMicros: 2_000,
  parse: parseDataForSeo,
  async query(q, auth): Promise<SerpResult> {
    const raw = await jsonCall<unknown>({ method: "POST", url: `${DATAFORSEO_BASE}/v3/serp/google/organic/live/advanced`, headers: { authorization: basic(auth) }, body: body(q), secrets: [auth.password, basic(auth), Buffer.from(`${auth.login}:${auth.password}`).toString("base64")], timeoutMs: 60_000 });
    const root = raw as { status_code?: number; status_message?: string; tasks?: { status_code?: number; status_message?: string }[] };
    const taskCode = root.tasks?.[0]?.status_code ?? root.status_code ?? 20000;
    if (taskCode >= 40000) throw new IntegrationHttpError(`DataForSEO: ${root.tasks?.[0]?.status_message ?? root.status_message ?? "ошибка"} (${taskCode})`, taskCode >= 50000 ? 502 : taskCode === 40201 || taskCode === 40200 ? 402 : 400, taskCode >= 50000);
    const p = parseDataForSeo(raw);
    return { raw, items: p.items, costMicros: p.costMicros || this.estCostMicros, hasAdBlock: p.hasAdBlock };
  },
  async checkAuth(auth) {
    try {
      const r = await jsonCall<{ tasks?: { result?: { money?: { balance?: number } }[] }[] }>({ method: "GET", url: `${DATAFORSEO_BASE}/v3/appendix/user_data`, headers: { authorization: basic(auth) }, secrets: [auth.password, basic(auth)], timeoutMs: 30_000 });
      const balance = r.tasks?.[0]?.result?.[0]?.money?.balance;
      return { ok: true, ...(typeof balance === "number" ? { balanceUsd: balance } : {}) };
    } catch (e) {
      if (e instanceof IntegrationHttpError && (e.status === 401 || e.status === 403)) return { ok: false, message: "Логин или пароль API не подходят. Это данные API (в личном кабинете DataForSEO → API Access), а не вход на сайт." };
      throw e;
    }
  },
};
