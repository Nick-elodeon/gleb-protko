/**
 * Tree «Кампания → Группа → Объявление» of the Meta screen (M1-3, B.1 item 4). Pure: leaf rows of the period (from `ads_daily_v`),
 * structure facts (`ads_objects`) and goals in, a sorted tree with sums, rates and the traffic light out.
 * Money fields are `null` when `money = false` (an SMM sees delivery quality, not spend): the server drops them, the UI never gets them.
 */
import type { Business } from "@/lib/db/schema";
import { assess, isInactive, type Assessment } from "./assess";
import { parseCampaignName } from "./naming";
import type { AdLeafRow } from "./repo";

export type ObjInfo = {
  externalId: string; level: "campaign" | "adset" | "ad"; name: string; status: string | null; effectiveStatus: string | null; learningState: string | null;
  budgetDailyCents: number | null; budgetLifetimeCents: number | null; budgetResource: string | null; business: Business | null; namingOk: boolean; lang: string | null;
  objective: string | null;
};

export type TreeNode = {
  level: "campaign" | "adset" | "ad";
  id: string; name: string; business: Business | null;
  status: string | null; learning: boolean; lang: string | null; namingOk: boolean;
  budget: { dailyCents: number | null; lifetimeCents: number | null; resource: string | null } | null;
  spendCents: number | null; impressions: number; clicks: number; linkClicks: number;
  /** Results Meta reports (leads and messages). */
  leads: number | null; cplCents: number | null;
  ctr: number | null; cpmCents: number | null; cpcCents: number | null;
  frequency: number | null;
  /** Deals the CRM counts for this campaign (campaign level only; null = not linkable yet). */
  crmLeads: number | null;
  days: number;
  assessment: Assessment;
  children: TreeNode[];
};

export type TreeCtx = {
  info: Map<string, ObjInfo>;
  targetCpl: (b: Business | null) => number | null;
  money: boolean;
  frequencyByCampaign?: Map<string, number>;
  crmByCampaign?: Map<string, number>;
  /** Active campaigns of the structure with no delivery in the period (shown so that «нет показов» is visible). */
  idleCampaigns?: ObjInfo[];
};

type Agg = { spend: number; imp: number; clicks: number; link: number; leads: number; days: number; v3: number };
const z = (): Agg => ({ spend: 0, imp: 0, clicks: 0, link: 0, leads: 0, days: 0, v3: 0 });
const add = (a: Agg, r: Pick<AdLeafRow, "spendCents" | "impressions" | "clicks" | "linkClicks" | "leads" | "days">) => { a.spend += r.spendCents; a.imp += r.impressions; a.clicks += r.clicks; a.link += r.linkClicks; a.leads += r.leads; a.days = Math.max(a.days, r.days); };

function node(level: TreeNode["level"], id: string, name: string, business: Business | null, a: Agg, ctx: TreeCtx, extra: { info?: ObjInfo; learning?: boolean; frequency?: number | null; crm?: number | null; children?: TreeNode[] } = {}): TreeNode {
  const info = extra.info;
  const learning = extra.learning ?? info?.learningState === "learning";
  const as = assess({
    spendCents: a.spend, impressions: a.imp, clicks: a.clicks, leads: a.leads, days: a.days, targetCplCents: ctx.targetCpl(business),
    status: info?.effectiveStatus ?? info?.status ?? null, learningState: learning ? "learning" : info?.learningState ?? null, frequency: extra.frequency ?? null,
  });
  const m = ctx.money;
  const p = parseCampaignName(name);
  return {
    level, id, name: name || id, business, status: info?.effectiveStatus ?? info?.status ?? null, learning, lang: info?.lang ?? p.lang, namingOk: info?.namingOk ?? p.namingOk,
    budget: info && (info.budgetDailyCents != null || info.budgetLifetimeCents != null) && m ? { dailyCents: info.budgetDailyCents, lifetimeCents: info.budgetLifetimeCents, resource: info.budgetResource } : null,
    spendCents: m ? a.spend : null, impressions: a.imp, clicks: a.clicks, linkClicks: a.link, leads: m ? a.leads : null,
    cplCents: m && a.leads > 0 ? Math.round(a.spend / a.leads) : null,
    ctr: a.imp > 0 ? (a.link || a.clicks) / a.imp : null, cpmCents: m && a.imp > 0 ? Math.round((a.spend / a.imp) * 1000) : null, cpcCents: m && (a.link || a.clicks) > 0 ? Math.round(a.spend / (a.link || a.clicks)) : null,
    frequency: extra.frequency ?? null, crmLeads: m ? extra.crm ?? null : null, days: a.days,
    // the verdict itself carries money («потрачено 34 €»): without money rights only the structural part is given
    assessment: m ? as : { ...as, text: as.inactive ? "Выключено" : as.learning ? as.text : as.enough ? "Данных достаточно." : "Наблюдаем: данных мало." },
    children: extra.children ?? [],
  };
}

const LIGHT_ORDER = { red: 0, yellow: 1, grey: 2, green: 3 } as const;

export function buildTree(leaves: AdLeafRow[], ctx: TreeCtx): TreeNode[] {
  const byCamp = new Map<string, Map<string, AdLeafRow[]>>();
  const campBiz = new Map<string, Business | null>(), campName = new Map<string, string>();
  for (const r of leaves) {
    const k = r.adsetId ?? "—";
    if (!byCamp.has(r.campaignId)) byCamp.set(r.campaignId, new Map());
    const sets = byCamp.get(r.campaignId)!;
    if (!sets.has(k)) sets.set(k, []);
    sets.get(k)!.push(r);
    campBiz.set(r.campaignId, r.business);
    if (r.campaignName) campName.set(r.campaignId, r.campaignName);
  }
  const out: TreeNode[] = [];
  for (const [cid, sets] of byCamp) {
    const cInfo = ctx.info.get(cid);
    const biz = cInfo?.business ?? campBiz.get(cid) ?? null;
    const cAgg = z();
    const children: TreeNode[] = [];
    for (const [sid, ads] of sets) {
      const sInfo = ctx.info.get(sid);
      const sAgg = z();
      const kids = ads.map((r) => {
        const a = z(); add(a, r); add(sAgg, r);
        return node("ad", r.adId, ctx.info.get(r.adId)?.name || r.adName || r.adId, biz, a, ctx, { info: ctx.info.get(r.adId) });
      }).sort((p, q) => (q.spendCents ?? q.impressions) - (p.spendCents ?? p.impressions));
      for (const r of ads) add(cAgg, r);
      children.push(node("adset", sid, sInfo?.name || (sid === "—" ? "Без группы (из файла)" : sid), biz, sAgg, ctx, { info: sInfo, children: kids }));
    }
    children.sort((p, q) => (q.spendCents ?? q.impressions) - (p.spendCents ?? p.impressions));
    const learning = children.some((c) => c.learning);
    out.push(node("campaign", cid, cInfo?.name || campName.get(cid) || cid, biz, cAgg, ctx, { info: cInfo, learning, frequency: ctx.frequencyByCampaign?.get(cid) ?? null, crm: ctx.crmByCampaign?.get(cid) ?? null, children }));
  }
  for (const c of ctx.idleCampaigns ?? []) {
    if (byCamp.has(c.externalId)) continue;
    out.push(node("campaign", c.externalId, c.name, c.business, z(), ctx, { info: c, crm: ctx.crmByCampaign?.get(c.externalId) ?? null }));
  }
  return out.sort((p, q) => (q.spendCents ?? q.impressions) - (p.spendCents ?? p.impressions) || LIGHT_ORDER[p.assessment.light] - LIGHT_ORDER[q.assessment.light]);
}

export type TreeFilter = { status?: "active" | "paused" | "all"; problemsOnly?: boolean; q?: string; lang?: string };

/** Filters apply to campaigns; a campaign stays when it or one of its descendants matches the status / problem filter. */
export function filterTree(tree: TreeNode[], f: TreeFilter): TreeNode[] {
  const q = f.q?.trim().toLowerCase();
  return tree.filter((c) => {
    if (q && !c.name.toLowerCase().includes(q)) return false;
    if (f.lang && c.lang !== f.lang) return false;
    if (f.status === "active" && isInactive(c.status)) return false;
    if (f.status === "paused" && !isInactive(c.status)) return false;
    if (f.problemsOnly && !(c.assessment.light === "red" || c.assessment.light === "yellow" || c.children.some((s) => s.assessment.light === "red" || s.children.some((a) => a.assessment.light === "red")))) return false;
    return true;
  });
}

export type TreeTotals = { campaigns: number; problems: number; unassignedNames: number; nonStandardNames: number };
export const treeSummary = (tree: TreeNode[]): TreeTotals => ({
  campaigns: tree.length, problems: tree.filter((c) => c.assessment.light === "red").length,
  unassignedNames: tree.filter((c) => c.business === null).length, nonStandardNames: tree.filter((c) => !c.namingOk).length,
});
