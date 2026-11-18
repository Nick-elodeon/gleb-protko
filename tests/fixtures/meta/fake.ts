/**
 * Fake Meta Graph / Marketing API for tests (no real token exists). `fakeMeta()` returns a `fetch` replacement and the recorded calls.
 * The handler gets the path (without the version) and the query; it answers `{ body, status?, headers? }`.
 */
export type Call = { method: string; path: string; params: Record<string, string>; token: string | null };
export type Answer = { body: unknown; status?: number; headers?: Record<string, string> };

export function fakeMeta(handler: (c: Call) => Answer | undefined) {
  const calls: Call[] = [];
  const f = async (input: URL | string | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input : input.url);
    const params: Record<string, string> = {};
    url.searchParams.forEach((v, k) => { params[k] = v; });
    const call: Call = { method: init?.method ?? "GET", path: url.pathname.replace(/^\/v[\d.]+\//, ""), params, token: params.access_token ?? null };
    calls.push(call);
    const a = handler(call) ?? { body: { error: { message: `fake: no answer for ${call.path}`, code: 100 } }, status: 400 };
    return new Response(JSON.stringify(a.body), { status: a.status ?? 200, headers: { "content-type": "application/json", ...(a.headers ?? {}) } });
  };
  return { fetch: f as unknown as typeof fetch, calls };
}

export const TOKEN = "EAAB" + "x".repeat(60) + "SECRETTAIL";

export const debugOk = (o: Partial<{ scopes: string[]; expires_at: number; is_valid: boolean }> = {}) => ({
  data: { app_id: "1234567890", type: "SYSTEM_USER", is_valid: o.is_valid ?? true, scopes: o.scopes ?? ["ads_read", "ads_management", "business_management"], expires_at: o.expires_at ?? 0, user_id: "9001" },
});

export const ACCOUNTS = {
  data: [
    { id: "act_111", account_id: "111", name: "Polar Recovery Club", currency: "EUR", timezone_name: "Europe/Riga", account_status: 1, business: { id: "b1", name: "Glebs Portfolio" } },
    { id: "act_222", account_id: "222", name: "HomeStory Riga", currency: "USD", timezone_name: "America/Los_Angeles", account_status: 1, business: { id: "b1", name: "Glebs Portfolio" } },
  ],
};

export const CAMPAIGNS = {
  data: [
    { id: "c1", name: "prc_meta_book_pinki_ru_firstsession_2611", status: "ACTIVE", effective_status: "ACTIVE", objective: "OUTCOME_LEADS", daily_budget: "2000", bid_strategy: "LOWEST_COST_WITHOUT_CAP" },
    { id: "c2", name: "hs_meta_lead_riga_lv_curtains_2611", status: "ACTIVE", effective_status: "ACTIVE", objective: "OUTCOME_LEADS", bid_strategy: "LOWEST_COST_WITHOUT_CAP" },
    { id: "c3", name: "Random old campaign", status: "PAUSED", effective_status: "PAUSED", objective: "OUTCOME_TRAFFIC", lifetime_budget: "50000", stop_time: "2026-12-31T00:00:00+0200" },
  ],
};
export const ADSETS = {
  data: [
    { id: "s1", name: "broad_feed", campaign_id: "c1", status: "ACTIVE", effective_status: "ACTIVE", optimization_goal: "LEAD_GENERATION", learning_stage_info: { status: "SUCCESS" }, targeting: { geo_locations: { countries: ["LV"] } } },
    { id: "s2", name: "riga_25_54", campaign_id: "c2", status: "ACTIVE", effective_status: "ACTIVE", daily_budget: "1500", optimization_goal: "LEAD_GENERATION", learning_stage_info: { status: "LEARNING" }, targeting: {} },
    { id: "s3", name: "old", campaign_id: "c3", status: "PAUSED", effective_status: "PAUSED", optimization_goal: "LINK_CLICKS", learning_stage_info: { status: "FAIL" } },
  ],
};
export const ADS = {
  data: [
    { id: "a1", name: "PRC_P-CHOICE_R20_HOBJ_TRN_RU_v1_2611", adset_id: "s1", campaign_id: "c1", status: "ACTIVE", effective_status: "ACTIVE", creative: { id: "cr1", name: "v1", thumbnail_url: "https://cdn.example/t1.jpg", object_type: "VIDEO", video_id: "v1", title: "Купель", body: "Приходите" } },
    { id: "a2", name: "static", adset_id: "s1", campaign_id: "c1", status: "ACTIVE", effective_status: "ACTIVE", creative: { id: "cr2", thumbnail_url: "https://cdn.example/t2.jpg", object_type: "PHOTO", image_url: "https://cdn.example/i2.jpg" } },
    { id: "a3", name: "curtains", adset_id: "s2", campaign_id: "c2", status: "ACTIVE", effective_status: "ACTIVE", creative: { id: "cr3", object_type: "PHOTO" } },
  ],
};

type Row = Record<string, unknown>;
export const ins = (date: string, o: { ad: string; adset: string; campaign: string; cname: string; spend: string; imp: number; clicks: number; link?: number; leads?: number; reach?: number; cur?: string; video3s?: number; thru?: number }): Row => ({
  date_start: date, date_stop: date, ad_id: o.ad, ad_name: `ad ${o.ad}`, adset_id: o.adset, adset_name: `set ${o.adset}`, campaign_id: o.campaign, campaign_name: o.cname,
  account_currency: o.cur ?? "EUR", spend: o.spend, impressions: String(o.imp), reach: String(o.reach ?? Math.round(o.imp * 0.7)), frequency: "1.4", clicks: String(o.clicks), inline_link_clicks: String(o.link ?? o.clicks),
  actions: [
    ...(o.leads ? [{ action_type: "lead", value: String(o.leads) }, { action_type: "onsite_conversion.lead_grouped", value: String(o.leads) }] : []),
    ...(o.video3s ? [{ action_type: "video_view", value: String(o.video3s) }] : []),
  ],
  ...(o.thru ? { video_thruplay_watched_actions: [{ action_type: "video_view", value: String(o.thru) }] } : {}),
});

export const C1 = "prc_meta_book_pinki_ru_firstsession_2611";
export const C2 = "hs_meta_lead_riga_lv_curtains_2611";

/** Ad-level insight rows for a day: Polar campaign c1 (two ads) and HomeStory campaign c2, both inside the Polar cabinet. */
export const adLevel = (date: string, k = 1): Row[] => [
  ins(date, { ad: "a1", adset: "s1", campaign: "c1", cname: C1, spend: (10 * k).toFixed(2), imp: 2000, clicks: 40, leads: 2, video3s: 800, thru: 300 }),
  ins(date, { ad: "a2", adset: "s1", campaign: "c1", cname: C1, spend: (5 * k).toFixed(2), imp: 1000, clicks: 10, leads: 0 }),
  ins(date, { ad: "a3", adset: "s2", campaign: "c2", cname: C2, spend: (7.5 * k).toFixed(2), imp: 1500, clicks: 30, leads: 1 }),
];
export const campLevel = (date: string): Row[] => [
  { date_start: date, campaign_id: "c1", campaign_name: C1, account_currency: "EUR", spend: "15.00", impressions: "3000", reach: "2000", frequency: "1.5" },
  { date_start: date, campaign_id: "c2", campaign_name: C2, account_currency: "EUR", spend: "7.50", impressions: "1500", reach: "1200", frequency: "1.25" },
];

/** A whole fake cabinet: token check, accounts, structure and insights filtered by the requested range (`time_range`) and level. */
export type Server = {
  debug?: ReturnType<typeof debugOk> | { error: { message: string; code: number } };
  accounts?: typeof ACCOUNTS;
  /** insight rows per account id; the handler cuts them to the asked days */
  insights?: (account: string, level: "ad" | "campaign", from: string, to: string, call: Call) => Row[] | Answer;
  structure?: boolean;
  fail?: (c: Call) => Answer | undefined;
};
export function metaServer(s: Server = {}) {
  return (c: Call): Answer | undefined => {
    const f = s.fail?.(c); if (f) return f;
    if (c.path === "debug_token") return { body: s.debug ?? debugOk() };
    if (c.path === "me/adaccounts") return { body: s.accounts ?? ACCOUNTS };
    const m = c.path.match(/^(act_\d+)\/(campaigns|adsets|ads|insights)$/);
    if (!m) return undefined;
    const [, acct, what] = m;
    if (what === "campaigns") return { body: acct === "act_111" ? CAMPAIGNS : { data: [] } };
    if (what === "adsets") return { body: acct === "act_111" ? ADSETS : { data: [] } };
    if (what === "ads") return { body: acct === "act_111" ? ADS : { data: [] } };
    const tr = JSON.parse(c.params.time_range ?? "{}") as { since: string; until: string };
    const level = c.params.level === "campaign" ? "campaign" : "ad";
    const r = s.insights?.(acct, level, tr.since, tr.until, c);
    if (!r) return { body: { data: [] } };
    if (!Array.isArray(r)) return r;
    return { body: { data: r.filter((x) => String(x.date_start) >= tr.since && String(x.date_start) <= tr.until) } };
  };
}
