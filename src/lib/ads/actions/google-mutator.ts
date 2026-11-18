/**
 * Google Ads mutations (M3-2, MARKETING-PLAN C.5; `03` §7) — the same `AdMutator` contract as Meta, behind `ads.actions.google` (off).
 * The read-only Google provider (connection, GAQL sync) is the M2 lane (`src/lib/ads/providers/google*`); this file does not depend on
 * it: it needs only an access token (`setGoogleTokenSource`, wired by that lane) and speaks REST `…:mutate` / `googleAds:search`.
 *   - status PAUSED / ENABLED for campaign, ad group, keyword; `CampaignBudget.amount_micros` (a shared budget is reported, the
 *     caller makes it owner-only); negatives on campaign / ad group / shared set, PHRASE or EXACT only; NEVER `remove` (the one exception: an IP block we created, M4-5).
 *   - `validateOnly: true` is the preview (the platform checks the request and applies nothing).
 *   - one HTTP call per write, no retries: 429 / RESOURCE_EXHAUSTED → rejected; 5xx / network → outcome unknown.
 */
import { createHash } from "node:crypto";
import { eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { AdAccount } from "@/lib/db/schema";
import { redact } from "@/lib/integrations/redact";
import { MutationOutcomeUnknown, MutationRejected, type AdMutator, type MutationOp, type MutationTarget, type ObjectSnapshot, type ProviderCtx } from "../providers/types";

type FetchLike = typeof fetch;
let gfetch: FetchLike = (...a) => fetch(...a);
/** Tests: the fake Google Ads REST endpoint. */
export function setGoogleMutateFetch(f: FetchLike | null) { gfetch = f ?? ((...a) => fetch(...a)); }

type TokenSource = (account: AdAccount) => Promise<string>;
let tokenSource: TokenSource | null = null;
/** The Google lane (M2) provides the OAuth / service-account access token here. */
export function setGoogleTokenSource(f: TokenSource | null) { tokenSource = f; }
export async function googleAccessToken(account: AdAccount): Promise<string> {
  if (!tokenSource) throw new MutationRejected("Google Ads ещё не подключён для изменений (нет источника токена).");
  return tokenSource(account);
}

const version = () => process.env.GOOGLE_ADS_API_VERSION || "v21";
const base = () => `https://googleads.googleapis.com/${version()}`;
const cid = (s: string) => s.replace(/\D/g, "");
const sha = (v: unknown) => createHash("sha1").update(JSON.stringify(v)).digest("hex").slice(0, 16);
export const microsToCents = (m: unknown) => { const n = Number(m); return Number.isFinite(n) ? Math.round(n / 10_000) : null; };
export const centsToMicros = (c: number) => String(Math.round(c) * 10_000);

async function loginCustomerId(customer: string): Promise<string | null> {
  const [a] = await db().select({ l: schema.adAccounts.loginCustomerId, p: schema.adAccounts.platform }).from(schema.adAccounts).where(eq(schema.adAccounts.externalId, customer));
  return a && a.p === "google" && a.l ? cid(a.l) : null;
}

async function call<T>(ctx: ProviderCtx, path: string, body: unknown): Promise<{ data: T; headers: Headers }> {
  const customer = cid(ctx.account.externalId);
  const headers: Record<string, string> = { "content-type": "application/json", authorization: `Bearer ${ctx.token}`, "developer-token": process.env.GOOGLE_ADS_DEVELOPER_TOKEN ?? "" };
  const login = await loginCustomerId(ctx.account.externalId);
  if (login) headers["login-customer-id"] = login;
  let res: Response;
  try {
    res = await gfetch(`${base()}/customers/${customer}/${path}`, { method: "POST", headers, body: JSON.stringify(body), signal: AbortSignal.timeout(60_000) });
  } catch (e) {
    throw new MutationOutcomeUnknown(`Google Ads не ответил: ${redact(e instanceof Error ? e.message : "network", [ctx.token])}`);
  }
  let data: unknown = null;
  try { data = await res.json(); } catch { data = null; }
  if (!res.ok) {
    const err = (data as { error?: { message?: string; status?: string; code?: number } } | null)?.error;
    const msg = redact(err?.message ?? `HTTP ${res.status}`, [ctx.token]).slice(0, 200);
    if (res.status >= 500) throw new MutationOutcomeUnknown(`Google Ads: временная ошибка (${res.status}), изменение могло примениться.`);
    if (res.status === 429 || err?.status === "RESOURCE_EXHAUSTED") throw new MutationRejected("Google Ads: лимит операций, изменение не применено.", err?.status, true);
    throw new MutationRejected(`Google Ads отклонил изменение: ${msg}`, err?.status ?? res.status);
  }
  if (data === null) throw new MutationOutcomeUnknown("Ответ Google Ads нельзя прочитать: изменение могло примениться.");
  return { data: data as T, headers: res.headers };
}

type Row = {
  campaign?: { id?: string; status?: string; campaignBudget?: string };
  adGroup?: { id?: string; status?: string; cpcBidMicros?: string };
  adGroupCriterion?: { criterionId?: string; status?: string; keyword?: { text?: string; matchType?: string } };
  campaignBudget?: { amountMicros?: string; explicitlyShared?: boolean; resourceName?: string };
};

const QUERY: Record<string, (id: string) => string> = {
  campaign: (id) => `SELECT campaign.id, campaign.status, campaign.campaign_budget, campaign_budget.amount_micros, campaign_budget.explicitly_shared FROM campaign WHERE campaign.id = ${Number(id)}`,
  ad_group: (id) => `SELECT ad_group.id, ad_group.status, ad_group.cpc_bid_micros FROM ad_group WHERE ad_group.id = ${Number(id)}`,
  keyword: (id) => { const [ag, cr] = id.split("~"); return `SELECT ad_group_criterion.criterion_id, ad_group_criterion.status, ad_group_criterion.keyword.text, ad_group_criterion.keyword.match_type FROM ad_group_criterion WHERE ad_group.id = ${Number(ag)} AND ad_group_criterion.criterion_id = ${Number(cr)}`; },
};

const RESOURCE: Record<string, { coll: string; path: string }> = {
  campaign: { coll: "campaigns", path: "campaigns:mutate" },
  ad_group: { coll: "adGroups", path: "adGroups:mutate" },
  keyword: { coll: "adGroupCriteria", path: "adGroupCriteria:mutate" },
};

/** Same idea as Meta: a hash of the fields an action may change or depend on. */
export const googleFingerprint = (level: string, r: Row) =>
  level === "campaign" ? sha([r.campaign?.status, r.campaignBudget?.amountMicros, r.campaignBudget?.explicitlyShared])
    : level === "ad_group" ? sha([r.adGroup?.status, r.adGroup?.cpcBidMicros]) : sha([r.adGroupCriterion?.status, r.adGroupCriterion?.keyword?.text, r.adGroupCriterion?.keyword?.matchType]);

export const googleMutator: AdMutator = {
  platform: "google",

  async readObject(ctx: ProviderCtx, target: MutationTarget): Promise<ObjectSnapshot | null> {
    const q = QUERY[target.level];
    if (!q) throw new MutationRejected(`Google: уровень «${target.level}» не поддерживается.`);
    const r = await call<{ results?: Row[] }>(ctx, "googleAds:search", { query: q(target.externalId) });
    const row = r.data.results?.[0];
    if (!row) return null;
    const status = row.campaign?.status ?? row.adGroup?.status ?? row.adGroupCriterion?.status ?? null;
    const isCampaign = target.level === "campaign";
    return {
      level: target.level, externalId: target.externalId, status, budgetDailyCents: isCampaign ? microsToCents(row.campaignBudget?.amountMicros) : null, budgetLifetimeCents: null,
      budgetResource: isCampaign ? (row.campaignBudget?.explicitlyShared ? "shared" : "campaign") : "none", budgetShared: isCampaign ? !!row.campaignBudget?.explicitlyShared : false,
      fingerprint: googleFingerprint(target.level, row),
    };
  },

  async mutate(ctx: ProviderCtx, target: MutationTarget, op: MutationOp, opts): Promise<{ requestId: string | null; validateOnly: boolean }> {
    const customer = cid(ctx.account.externalId);
    const validateOnly = !!opts.validateOnly;
    let path: string, body: Record<string, unknown>;
    if (op.op === "status" || op.op === "keyword_status") {
      const r = RESOURCE[target.level];
      if (!r) throw new MutationRejected(`Google: уровень «${target.level}» не поддерживается.`);
      const status = op.status === "ACTIVE" ? "ENABLED" : op.status;
      if (status !== "PAUSED" && status !== "ENABLED") throw new MutationRejected("Google: статус только PAUSED или ENABLED (REMOVE не делаем никогда).");
      path = r.path;
      body = { operations: [{ update: { resourceName: `customers/${customer}/${r.coll}/${target.externalId}`, status }, updateMask: "status" }] };
    } else if (op.op === "budget") {
      if (target.level !== "campaign") throw new MutationRejected("Google: бюджет меняется только у кампании.");
      if (!Number.isInteger(op.dailyCents) || op.dailyCents <= 0) throw new MutationRejected("Бюджет должен быть больше нуля.");
      const r = await call<{ results?: Row[] }>(ctx, "googleAds:search", { query: QUERY.campaign(target.externalId) });
      const budget = r.data.results?.[0]?.campaign?.campaignBudget;
      if (!budget) throw new MutationRejected("Google: у кампании не найден бюджет.");
      path = "campaignBudgets:mutate";
      body = { operations: [{ update: { resourceName: budget, amountMicros: centsToMicros(op.dailyCents) }, updateMask: "amount_micros" }] };
    } else if (op.op === "negative_add") {
      if (op.matchType !== "PHRASE" && op.matchType !== "EXACT") throw new MutationRejected("Минус-слова только фразовые или точные.");
      const keyword = { text: op.text.trim().slice(0, 80), matchType: op.matchType };
      if (op.level === "campaign") { path = "campaignCriteria:mutate"; body = { operations: [{ create: { campaign: `customers/${customer}/campaigns/${target.externalId}`, negative: true, keyword } }] }; }
      else if (op.level === "ad_group") { path = "adGroupCriteria:mutate"; body = { operations: [{ create: { adGroup: `customers/${customer}/adGroups/${target.externalId}`, negative: true, keyword } }] }; }
      else { path = "sharedCriteria:mutate"; body = { operations: [{ create: { sharedSet: `customers/${customer}/sharedSets/${target.externalId}`, keyword } }] }; }
    } else if (op.op === "ip_block") {
      // M4-5 (critic P1-17): only a campaign, only an exact /32 (IPv4) or /64 (IPv6); removing touches only the criterion we created
      if (target.level !== "campaign") throw new MutationRejected("Google: исключение IP только на уровне кампании.");
      path = "campaignCriteria:mutate";
      if (op.action === "add") {
        const { isAllowedExclusion } = await import("../protect/hits");
        if (!isAllowedExclusion(op.cidr)) throw new MutationRejected("Исключаем только точный адрес: /32 для IPv4 или /64 для IPv6.");
        const ipAddress = op.cidr.endsWith("/32") ? op.cidr.slice(0, -3) : op.cidr;
        body = { operations: [{ create: { campaign: `customers/${customer}/campaigns/${target.externalId}`, negative: true, ipBlock: { ipAddress } } }] };
      } else {
        if (!new RegExp(`^customers/${customer}/campaignCriteria/${target.externalId}~\\d+$`).test(op.resource)) throw new MutationRejected("Google: можно удалить только своё исключение IP этой кампании.");
        body = { operations: [{ remove: op.resource }] };
      }
    } else {
      throw new MutationRejected("Google: такого изменения мы не делаем.");
    }
    const res = await call<{ results?: { resourceName?: string }[]; partialFailureError?: unknown }>(ctx, path, { ...body, validateOnly, partialFailure: false });
    if (res.data.partialFailureError) throw new MutationRejected("Google Ads: операция не прошла проверку.");
    // an IP block answers the criterion resource name: it is what the removal needs later
    if (op.op === "ip_block") return { requestId: res.data.results?.[0]?.resourceName ?? null, validateOnly };
    return { requestId: res.headers.get("request-id") ?? res.data.results?.[0]?.resourceName ?? null, validateOnly };
  },
};
