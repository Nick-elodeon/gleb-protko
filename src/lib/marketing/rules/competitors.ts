/**
 * Rules K1 and K2 (M5-5, MARKETING-PLAN H.2 and E.3). Both are «check» cards: they inform, they never pause anything and never touch a cabinet.
 *   K1 «Конкурентное давление»: a new or stronger advertiser on a hot cluster (an event of the last 7 days) AND our average CPC +30 % against the 14 days
 *      before AND our share of the ad block down; needs ≥ 7 snapshots of the cluster. Without the CPC rise only a «Наблюдаем» line is shown:
 *      the plan separates lawful competition in the auction from suspected invalid clicks (that is the protection module, not this rule).
 *   K2 «Пропали из выдачи»: our ad is missing on a hot cluster for ≥ 2 days while a Google campaign is on → a diagnosis card (budget? disapproved? bid?).
 */
import type { Candidate, RuleDef, RuleInput, Watch } from "../cards/types";
import { dayShift } from "../period";
import { eur } from "./helpers";

const none = () => ({ cards: [] as Candidate[], watches: [] as Watch[] });
const range = (input: RuleInput, days: number) => ({ from: dayShift(input.today, -days), to: input.today });

const K1: RuleDef = {
  key: "K1", title: "Конкурентное давление", topic: "money",
  what: "По горячему кластеру появился новый или заметно усилился рекламодатель, цена нашего клика выросла не меньше чем на 30 % за 7 дней к предыдущим 14, а наша доля в рекламном блоке упала. Нужно не меньше 7 снимков выдачи за неделю. Паузу карточка не предлагает.",
  defaults: { minSnapshots: 7, cpcGrowth: 0.3, shareDropPp: 10 },
  evaluate(input, p) {
    const out = none(), c = input.competitors;
    if (!c) return out;
    const by = new Map<string, typeof c.events>();
    for (const e of c.events) if (e.kind === "new_advertiser" || e.kind === "advertiser_up") by.set(e.cluster, [...(by.get(e.cluster) ?? []), e]);
    for (const [cluster, evs] of by) {
      if ((c.snapshots7[cluster] ?? 0) < p.minSnapshots) { out.watches.push({ ruleKey: "K1", objectId: cluster, objectName: cluster, text: `Наблюдаем «${cluster}»: снимков выдачи меньше ${p.minSnapshots} за неделю, выводов о конкурентах пока нет.` }); continue; }
      const growth = c.cpc && c.cpc.base14Cents > 0 ? c.cpc.last7Cents / c.cpc.base14Cents - 1 : null;
      const sd = c.shareDrop[cluster];
      const dropPp = sd ? sd.before - sd.now : null;
      if (growth === null || growth < p.cpcGrowth || dropPp === null || dropPp < p.shareDropPp) {
        out.watches.push({ ruleKey: "K1", objectId: cluster, objectName: cluster, text: `Наблюдаем «${cluster}»: в выдаче появился конкурент (${evs[0]!.name ?? evs[0]!.domain}), но цена нашего клика ${growth === null ? "пока не сравнима" : `выросла на ${Math.round(growth * 100)} %`} и доля показов ${dropPp === null ? "не сравнима" : dropPp >= p.shareDropPp ? "упала" : "держится"}: этого мало для вывода.` });
        continue;
      }
      const w = range(input, 7);
      out.cards.push({
        ruleKey: "K1", objectPlatform: "google", objectId: cluster, objectName: cluster,
        title: `Конкуренция по «${cluster}»: давление растёт`,
        observation: `${evs.map((e) => e.text).slice(0, 2).join(" ")} Цена нашего клика выросла на ${Math.round((growth) * 100)} %, наша доля в рекламном блоке упала с ${sd!.before} % до ${sd!.now} %.`,
        evidence: { window: { from: dayShift(w.from, 1), to: w.to }, sufficiency: "enough", facts: [
          { key: "snapshots", label: "Снимков выдачи за 7 дней", value: c.snapshots7[cluster] ?? 0, unit: "count" },
          { key: "cpc_now", label: "Цена клика, 7 дней", value: c.cpc!.last7Cents, unit: "cents", money: true },
          { key: "cpc_base", label: "Цена клика, 14 дней до этого", value: c.cpc!.base14Cents, unit: "cents", money: true },
          { key: "share", label: "Наша доля в рекламе (было → стало)", value: `${sd!.before} % → ${sd!.now} %`, unit: "text" },
          ...evs.slice(0, 3).map((e, i) => ({ key: `ev${i + 1}`, label: `Событие ${i + 1}`, value: e.text, unit: "text" as const })),
        ] },
        proposal: { action: "Проверьте Quality Score и ставки по ключам кластера; бюджет вручную можно сместить на кластеры без этого конкурента", kind: "check", topic: "money", risk: "Выдача персонализирована, один снимок — оценка. Пауза не требуется: это обычная конкуренция в аукционе.", assumptions: [`Сейчас цена клика ${eur(c.cpc!.last7Cents)} против ${eur(c.cpc!.base14Cents)}; причина может быть и не в конкуренте (сезон, лендинг).`] },
        moneyEffect: null, confidence: "medium", urgency: "normal",
      });
    }
    return out;
  },
};

const K2: RuleDef = {
  key: "K2", title: "Пропали из выдачи", topic: "money",
  what: "Нашей рекламы нет в выдаче по горячему кластеру уже 2 дня, хотя раньше она показывалась, а кампания Google включена. Карточка просит проверить бюджет, отклонение объявления и ставку.",
  defaults: { withinDays: 3 },
  evaluate(input, p) {
    const out = none(), c = input.competitors;
    if (!c || c.campaignActive === false) return out;
    const from = dayShift(input.today, -p.withinDays);
    for (const e of c.events.filter((x) => x.kind === "our_gone" && x.day >= from)) {
      out.cards.push({
        ruleKey: "K2", objectPlatform: "google", objectId: e.cluster, objectName: e.cluster,
        title: `Нас нет в рекламе по «${e.cluster}»`,
        observation: e.text,
        evidence: { window: { from, to: input.today }, sufficiency: "enough", facts: [{ key: "ev", label: "Что видим", value: e.text, unit: "text" }, { key: "active", label: "Кампания Google", value: c.campaignActive === true ? "включена" : "статус неизвестен", unit: "text" }] },
        proposal: { action: "Проверьте в Google Ads: не исчерпан ли дневной бюджет, не отклонено ли объявление, не упала ли ставка ниже порога показа", kind: "check", topic: "money", risk: "Один из снимков мог не показать рекламу из-за персонализации выдачи: убедитесь в кабинете.", assumptions: ["Выдача снимается из Риги в заданные часы; бюджет мог закончиться днём."] },
        moneyEffect: null, confidence: "medium", urgency: "normal",
      });
    }
    return out;
  },
};

export const COMPETITOR_RULES: RuleDef[] = [K1, K2];
