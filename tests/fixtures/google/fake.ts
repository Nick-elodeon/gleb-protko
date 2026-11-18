/**
 * Fake Google (OAuth token endpoint + Google Ads REST) for tests: no real key, project or customer exists. `fakeGoogle()` returns a `fetch`
 * replacement for `setIntegrationFetch` and the recorded calls. GAQL is answered by the resource after FROM; every answer is the camelCase JSON
 * the REST API returns (int64 as strings). Fixture cabinet: customer 1234567890 (EUR, Europe/Riga), a Search campaign with one group, one ad,
 * two keywords, and a Performance Max campaign with an asset group (no ad group, no keywords).
 */
import { generateKeyPairSync } from "node:crypto";

export type GCall = { method: string; url: string; host: string; path: string; customer: string | null; query: string | null; body: unknown; headers: Record<string, string> };
export type GAnswer = { body: unknown; status?: number };
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Rows = Record<string, any>[];
export type GServer = {
  /** Answer a GAQL query. Return undefined to use the default fixture of the resource. */
  gaql?: (customer: string, query: string, call: GCall) => Rows | GAnswer | undefined;
  accessible?: string[];
  planner?: (customer: string, method: string, body: Record<string, unknown>, call: GCall) => unknown;
  token?: () => GAnswer;
  /** Per-call hook, e.g. to count operations. */
  onCall?: (c: GCall) => void;
};

const pair = generateKeyPairSync("rsa", { modulusLength: 2048, privateKeyEncoding: { type: "pkcs8", format: "pem" }, publicKeyEncoding: { type: "spki", format: "pem" } });
export const SA_EMAIL = "gp-marketing@gp-marketing-1.iam.gserviceaccount.com";
export const PRIVATE_KEY = pair.privateKey as string;
export const SECRET_TAIL = "SECRETTAIL-PRIVATE";
export const saJson = (extra: Record<string, unknown> = {}) => JSON.stringify({ type: "service_account", project_id: "gp-marketing-1", private_key_id: "kid1", private_key: PRIVATE_KEY, client_email: SA_EMAIL, client_id: "1", ...extra });
export const oauthJson = () => JSON.stringify({ type: "authorized_user", client_id: "cid.apps.googleusercontent.com", client_secret: "GOCSPX-" + SECRET_TAIL, refresh_token: "1//" + SECRET_TAIL });
export const ACCESS_TOKEN = "ya29.FAKE-ACCESS-TOKEN-" + "z".repeat(30);
export const CUSTOMER = "1234567890";

export const dayAdd = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
export const rangeOf = (q: string) => { const m = /BETWEEN '(\d{4}-\d{2}-\d{2})' AND '(\d{4}-\d{2}-\d{2})'/.exec(q); return m ? { from: m[1], to: m[2] } : null; };
export const eachDay = (from: string, to: string) => { const out: string[] = []; for (let d = from; d <= to; d = dayAdd(d, 1)) out.push(d); return out; };

export const CAMP_SEARCH = "100", CAMP_PMAX = "101", GROUP = "200", AD = "300", KW1 = "400", KW2 = "401", ASSET = "500";
export const N_SEARCH = "prc_google_search_ledus_lv_2611", N_PMAX = "hs_google_pmax_curtains_2611";

const customerRow = (id = CUSTOMER) => ({ customer: { id, descriptiveName: "Polar Recovery Club", currencyCode: "EUR", timeZone: "Europe/Riga", status: "ENABLED", manager: false, testAccount: false, autoTaggingEnabled: true } });

/** Metrics of one day: 5 € spend, 200 impressions, 20 clicks, 1 conversion per object. */
export const metrics = (o: Partial<{ cost: number; impr: number; clicks: number; conv: number }> = {}, camp = false) => ({
  costMicros: String(o.cost ?? 5_000_000), impressions: String(o.impr ?? 200), clicks: String(o.clicks ?? 20), conversions: o.conv ?? 1, conversionsValue: (o.conv ?? 1) * 50,
  ...(camp ? { invalidClicks: "2", searchImpressionShare: 0.6, searchBudgetLostImpressionShare: 0.25, searchRankLostImpressionShare: 0.15, topImpressionPercentage: 0.7, absoluteTopImpressionPercentage: 0.4 } : {}),
});

function insights(q: string): Rows {
  const r = rangeOf(q); if (!r) return [];
  const days = eachDay(r.from, r.to);
  const camp = /FROM campaign WHERE/.test(q) && !/segments\.hour|segments\.device|segments\.geo/.test(q);
  const out: Rows = [];
  for (const d of days) {
    const seg = { date: d };
    if (camp) { out.push({ campaign: { id: CAMP_SEARCH, name: N_SEARCH }, segments: seg, metrics: metrics({}, true) }, { campaign: { id: CAMP_PMAX, name: N_PMAX }, segments: seg, metrics: metrics({ cost: 3_000_000, clicks: 10, conv: 0 }, true) }); }
    else if (/FROM ad_group WHERE/.test(q)) out.push({ adGroup: { id: GROUP, name: "ledus vanna" }, campaign: { id: CAMP_SEARCH, name: N_SEARCH }, segments: seg, metrics: metrics() });
    else if (/FROM ad_group_ad WHERE/.test(q)) out.push({ adGroupAd: { ad: { id: AD, name: "RSA 1" } }, adGroup: { id: GROUP, name: "ledus vanna" }, campaign: { id: CAMP_SEARCH, name: N_SEARCH }, segments: seg, metrics: metrics() });
    else if (/FROM keyword_view/.test(q)) out.push({ adGroupCriterion: { criterionId: KW1, keyword: { text: "ledus vanna rīga", matchType: "PHRASE" } }, adGroup: { id: GROUP, name: "ledus vanna" }, campaign: { id: CAMP_SEARCH, name: N_SEARCH }, segments: seg, metrics: metrics({ cost: 2_000_000, clicks: 8 }) });
    else if (/FROM asset_group WHERE/.test(q)) out.push({ assetGroup: { id: ASSET, name: "PMax kardiff" }, campaign: { id: CAMP_PMAX, name: N_PMAX }, segments: seg, metrics: metrics({ cost: 3_000_000, clicks: 10, conv: 0 }) });
  }
  return out;
}

function hours(q: string): Rows {
  const r = rangeOf(q); if (!r || !/segments\.hour/.test(q)) return [];
  const out: Rows = [];
  for (const d of eachDay(r.from, r.to)) for (const h of [9, 12, 15, 21]) out.push({ campaign: { id: CAMP_SEARCH }, segments: { date: d, hour: h }, metrics: { costMicros: h === 21 ? "6000000" : "1000000", impressions: "50", clicks: String(h === 21 ? 10 : 4), conversions: h === 21 ? 0 : 1 } });
  return out;
}

export const defaults: Record<string, (q: string, customer: string) => Rows> = {
  "FROM customer_client": () => [],
  "FROM campaign_search_term_view": (q) => { const r = rangeOf(q); return r ? [{ campaignSearchTermView: { searchTerm: "kardiff pmax term" }, campaign: { id: CAMP_PMAX }, segments: { date: r.to }, metrics: { clicks: "3", impressions: "30", costMicros: "900000", conversions: 0 } }] : []; },
  "FROM search_term_view": (q) => { const r = rangeOf(q); return r ? [
    { searchTermView: { searchTerm: "ledus vanna rīga", status: "ADDED" }, segments: { date: r.to, keyword: { info: { text: "ledus vanna rīga", matchType: "PHRASE" } } }, campaign: { id: CAMP_SEARCH }, adGroup: { id: GROUP }, metrics: { clicks: "12", impressions: "90", costMicros: "6000000", conversions: 2 } },
    { searchTermView: { searchTerm: "ledus vanna pirkt", status: "NONE" }, segments: { date: r.to, keyword: { info: { text: "ledus vanna rīga", matchType: "PHRASE" } } }, campaign: { id: CAMP_SEARCH }, adGroup: { id: GROUP }, metrics: { clicks: "9", impressions: "40", costMicros: "7000000", conversions: 0 } },
  ] : []; },
  "FROM campaign_criterion": () => [],
  "FROM shared_set": () => [],
  "FROM campaign_shared_set": () => [],
  "FROM shared_criterion": () => [],
  "FROM change_event": () => [{ changeEvent: { changeDateTime: "2026-11-17 14:03:22.000000", changeResourceType: "CAMPAIGN_BUDGET", changeResourceName: "customers/1234567890/campaignBudgets/9", clientType: "GOOGLE_ADS_WEB_CLIENT", userEmail: "owner@example.com", resourceChangeOperation: "UPDATE", changedFields: "amount_micros", campaign: `customers/${CUSTOMER}/campaigns/${CAMP_SEARCH}` } }],
  "FROM recommendation_subscription": () => [{ recommendationSubscription: { type: "KEYWORD", status: "ENABLED" } }, { recommendationSubscription: { type: "CAMPAIGN_BUDGET", status: "PAUSED" } }],
  "FROM recommendation": () => [
    { recommendation: { resourceName: `customers/${CUSTOMER}/recommendations/r1`, type: "TARGET_CPA_OPT_IN", campaign: `customers/${CUSTOMER}/campaigns/${CAMP_SEARCH}`, dismissed: false, targetCpaOptInRecommendation: { recommendedTargetCpaMicros: "4000000" } } },
    { recommendation: { resourceName: `customers/${CUSTOMER}/recommendations/r2`, type: "SITELINK_ASSET", campaign: `customers/${CUSTOMER}/campaigns/${CAMP_SEARCH}`, dismissed: false } },
  ],
  "FROM campaign WHERE campaign.status": () => [
    { campaign: { id: CAMP_SEARCH, name: N_SEARCH, status: "ENABLED", primaryStatus: "ELIGIBLE", servingStatus: "SERVING", advertisingChannelType: "SEARCH", biddingStrategyType: "MAXIMIZE_CONVERSIONS", startDate: "2026-10-01" }, campaignBudget: { id: "9", amountMicros: "20000000", explicitlyShared: false, period: "DAILY" } },
    { campaign: { id: CAMP_PMAX, name: N_PMAX, status: "ENABLED", primaryStatus: "ELIGIBLE", servingStatus: "SERVING", advertisingChannelType: "PERFORMANCE_MAX", biddingStrategyType: "MAXIMIZE_CONVERSIONS" }, campaignBudget: { id: "10", amountMicros: "15000000", explicitlyShared: true, period: "DAILY" } },
  ],
  "FROM ad_group WHERE ad_group.status": () => [{ adGroup: { id: GROUP, name: "ledus vanna", status: "ENABLED", type: "SEARCH_STANDARD", cpcBidMicros: "500000" }, campaign: { id: CAMP_SEARCH } }],
  "FROM ad_group_ad WHERE ad_group_ad.status": () => [{ adGroupAd: { status: "ENABLED", ad: { id: AD, name: "", type: "RESPONSIVE_SEARCH_AD", finalUrls: ["https://polar.example/lv"], responsiveSearchAd: { headlines: [{ text: "Ledus vanna Rīgā" }], descriptions: [{ text: "Rezervē vietu" }] } }, policySummary: { approvalStatus: "APPROVED", reviewStatus: "REVIEWED" }, adStrength: "GOOD" }, adGroup: { id: GROUP }, campaign: { id: CAMP_SEARCH } }],
  "FROM ad_group_criterion": () => [
    { adGroupCriterion: { criterionId: KW1, status: "ENABLED", negative: false, keyword: { text: "ledus vanna rīga", matchType: "PHRASE" }, qualityInfo: { qualityScore: 7, creativeQualityScore: "AVERAGE", postClickQualityScore: "ABOVE_AVERAGE", searchPredictedCtr: "ABOVE_AVERAGE" }, effectiveCpcBidMicros: "600000" }, adGroup: { id: GROUP }, campaign: { id: CAMP_SEARCH } },
    { adGroupCriterion: { criterionId: KW2, status: "ENABLED", negative: false, keyword: { text: "cold plunge", matchType: "BROAD" }, qualityInfo: {}, effectiveCpcBidMicros: "400000" }, adGroup: { id: GROUP }, campaign: { id: CAMP_SEARCH } },
    { adGroupCriterion: { criterionId: "402", status: "ENABLED", negative: true, keyword: { text: "bezmaksas", matchType: "PHRASE" } }, adGroup: { id: GROUP }, campaign: { id: CAMP_SEARCH } },
  ],
  "FROM asset_group WHERE asset_group.status": () => [{ assetGroup: { id: ASSET, name: "PMax kardiff", status: "ENABLED", adStrength: "GOOD" }, campaign: { id: CAMP_PMAX } }],
};

export function fakeGoogle(server: GServer = {}) {
  const calls: GCall[] = [];
  const f = async (input: URL | string | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input : input.url);
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((v, k) => { headers[k.toLowerCase()] = v; });
    const raw = init?.body instanceof URLSearchParams ? init.body.toString() : typeof init?.body === "string" ? init.body : null;
    let body: unknown = raw;
    try { body = raw ? JSON.parse(raw) : null; } catch { /* a form body */ }
    const m = /customers\/(\d+)(?::(\w+)|\/googleAds:searchStream)?/.exec(url.pathname);
    const query = body && typeof body === "object" && "query" in (body as object) ? String((body as { query: unknown }).query) : null;
    const call: GCall = { method: init?.method ?? "GET", url: url.toString(), host: url.host, path: url.pathname, customer: m?.[1] ?? null, query, body, headers };
    calls.push(call); server.onCall?.(call);
    const j = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });
    if (url.host === "oauth2.googleapis.com") { const a = server.token?.() ?? { body: { access_token: ACCESS_TOKEN, expires_in: 3600, token_type: "Bearer" } }; return j(a.body, a.status ?? 200); }
    if (url.pathname.endsWith("customers:listAccessibleCustomers")) return j({ resourceNames: (server.accessible ?? [CUSTOMER]).map((c) => `customers/${c}`) });
    if (m?.[2] === "generateKeywordHistoricalMetrics" || m?.[2] === "generateKeywordIdeas") return j(server.planner?.(m[1], m[2], body as Record<string, unknown>, call) ?? { results: [] });
    if (query !== null && m) {
      const custom = server.gaql?.(m[1], query, call);
      if (custom && !Array.isArray(custom)) return j(custom.body, custom.status ?? 200);
      if (custom) return j([{ results: custom }]);
      if (/FROM customer$/.test(query.trim())) return j([{ results: [customerRow(m[1])] }]);
      if (/segments\.hour/.test(query)) return j([{ results: hours(query) }]);
      if (/segments\.(device|geo)/.test(query) || /FROM geographic_view/.test(query)) return j([{ results: [] }]);
      if (/FROM geo_target_constant/.test(query)) return j([{ results: [{ geoTargetConstant: { id: "2428", name: "Latvia", countryCode: "LV", targetType: "Country" } }] }]);
      if (/FROM language_constant/.test(query)) return j([{ results: [{ languageConstant: { id: "1020", code: "lv", name: "Latvian" } }, { languageConstant: { id: "1031", code: "ru", name: "Russian" } }, { languageConstant: { id: "1000", code: "en", name: "English" } }] }]);
      if (/segments\.date BETWEEN/.test(query) && /metrics\.cost_micros/.test(query) && !/search_term/.test(query)) return j([{ results: insights(query) }]);
      for (const [k, fn] of Object.entries(defaults)) if (query.includes(k)) return j([{ results: fn(query, m[1]) }]);
      return j({ error: { code: 400, message: "fake: unknown query", status: "INVALID_ARGUMENT", details: [{ errors: [{ errorCode: { queryError: "UNRECOGNIZED_FIELD" }, message: "fake" }] }] } }, 400);
    }
    return j({ error: { code: 404, message: "fake: no route " + url.pathname } }, 404);
  };
  return { fetch: f as unknown as typeof fetch, calls };
}

/** The error body Google returns when the Cloud project is not approved for production data. */
export const NOT_APPROVED = { error: { code: 403, message: "The caller does not have permission", status: "PERMISSION_DENIED", details: [{ "@type": "type.googleapis.com/google.ads.googleads.v22.errors.GoogleAdsFailure", errors: [{ errorCode: { authorizationError: "CLOUD_PROJECT_NOT_APPROVED_FOR_PRODUCTION" }, message: "Project is not approved" }] }] } };
