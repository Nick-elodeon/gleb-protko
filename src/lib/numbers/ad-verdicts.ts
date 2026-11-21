/**
 * Данные для вердиктов «Объявлений»: строки объявлений Meta и кампании Google за 14 дней по вчера (читаем только через `ads/repo`),
 * цели цены заявки по бизнесам (`marketing/targets`), пороги M6 с правками владельца. Права: расходы видят те, у кого `ads.read`.
 */
import type { Business } from "../db/schema";
import type { Session } from "../auth";
import { ymd } from "../time";
import { dayShift } from "../marketing/period";
import { resolveTargets } from "../marketing/targets";
import { loadRuleParams } from "../marketing/cards/store";
import { ruleDefaults } from "../marketing/rules/catalog";
import { friendlyAdName } from "../ads/core";
import { t } from "@/i18n";
import { adScope, adsCampaignDays, assertAdsRead, loadAdRows } from "../ads/repo";
import { judgeAll, medianCplCents, type AdUnit, type VerdictRow } from "../ads/verdicts";

export type AdVerdictsData = { rows: VerdictRow[]; today: string; windowDays: number; lastDay: string | null; targetByBusiness: Record<string, number | null> };

export async function loadAdVerdicts(s: Session, opts: { business?: Business | "all"; today?: string } = {}): Promise<AdVerdictsData> {
  assertAdsRead(s);
  const today = opts.today ?? ymd(new Date());
  const scope = adScope(s, opts.business);
  const windowDays = ruleDefaults("M6").windowDays;
  const from = dayShift(today, -windowDays), to = dayShift(today, -1);
  const [adRows, campDays] = await Promise.all([loadAdRows(scope, from, to, { counted: true }), adsCampaignDays(scope, from, to)]);

  const units = new Map<string, AdUnit>();
  for (const r of adRows) {
    if (!r.adId) continue;
    const key = `meta:${r.adId}:${r.business ?? "-"}`;
    const u = units.get(key) ?? {
      id: r.adId, name: friendlyAdName({ adId: r.adId, adName: r.adName ?? "", adsetName: r.creativeName ?? "", campaignName: r.campaignName ?? "" }, t("numbers.adVerdicts.adFallback")),
      campaignName: r.campaignName ?? "", platform: "meta" as const, business: r.business ?? null, groupKey: `${r.business ?? "-"}:${r.campaignId}:${r.adsetId ?? ""}`, days: [],
    };
    u.days.push({ date: r.date, spendCents: r.spendCents, impressions: r.impressions, clicks: r.clicks, leads: r.leads, frequency: r.frequency ?? null });
    units.set(key, u);
  }
  for (const r of campDays) {
    if (r.platform !== "google") continue;
    const key = `google:${r.campaignId}:${r.business ?? "-"}`;
    const u = units.get(key) ?? { id: r.campaignId, name: r.campaignName || r.campaignId, campaignName: r.campaignName, platform: "google" as const, business: r.business, groupKey: `google:${r.campaignId}`, days: [] };
    u.days.push({ date: r.date, spendCents: r.spendCents, impressions: r.impressions, clicks: r.clicks, leads: r.leads });
    units.set(key, u);
  }

  const businesses: (Business | null)[] = [null, "polar", "homestory"];
  const targetByBusiness: Record<string, number | null> = {};
  const rows: VerdictRow[] = [];
  for (const b of businesses) {
    const list = [...units.values()].filter((u) => u.business === b);
    if (!list.length) continue;
    const target = b ? (await resolveTargets(b, today)).values.cplCents : null;
    targetByBusiness[b ?? "none"] = target;
    const over = b ? (await loadRuleParams(b)).over["M6"]?.params : undefined;
    const extra = over?.spendMult ? { spendMult: over.spendMult } : {};
    if (target) { rows.push(...judgeAll(list, { today, targetCents: target, targetSource: "owner", windowDays, ...extra })); continue; }
    // Цель не задана: сравниваем с серединой цены заявки своих же объявлений той же платформы (Meta и Google считают заявки по-разному).
    for (const platform of ["meta", "google"] as const) {
      const part = list.filter((u) => u.platform === platform);
      if (!part.length) continue;
      const med = medianCplCents(part, from, to);
      rows.push(...judgeAll(part, { today, targetCents: med, targetSource: med ? "median" : "owner", windowDays, ...extra }));
    }
  }
  const rank = { "не работает": 0, "работает": 1, "мало данных": 2 } as const;
  rows.sort((a, b) => rank[a.verdict.word] - rank[b.verdict.word] || b.verdict.spendCents - a.verdict.spendCents);
  const last = [...adRows.map((r) => r.date), ...campDays.map((r) => r.date)].sort().at(-1) ?? null;
  return { rows, today, windowDays, lastDay: last, targetByBusiness };
}
