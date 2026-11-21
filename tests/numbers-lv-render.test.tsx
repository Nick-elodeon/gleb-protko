/** LV: плитки цифр «Сегодня» (lib/numbers + lineModel + OwnerLine) не содержат кириллицы; RU остаётся прежним. Без БД: подписи собраны чистыми функциями модуля. */
import { describe, it, expect, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {}, refresh: () => {} }), usePathname: () => "/", useSearchParams: () => new URLSearchParams() }));

import { withLocale } from "@/i18n/server";
import { OwnerLine } from "@/components/ui/owner-line";
import { lineModel } from "@/lib/today/line";
import { atDay, costPerLead, count, eurC, leadsPhrase, clientsOwePhrase, ordersPhrase, invoicesPhrase, paymentsPhrase, adLeadsPhrase, NUM_LABELS, profitLabel, verdictOf, type Num, type AdSpend, type OwnerLine as OwnerLineData } from "@/lib/numbers";
import { t } from "@/i18n";
import { dayLabel } from "@/lib/format";
import { chipLabel } from "@/lib/decisions/rank";

const NOW = new Date("2026-11-21T08:00:00Z");
const CY = /[А-Яа-яЁё]/;
const per = (label: string) => ({ from: "2026-11-01", to: "2026-11-21", label });
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

/** Всё, что считает модуль numbers без БД: те же функции, что зовут received/owed/crmLeads/adSpend/profit. */
const build = (leadsN: number, adLeadsN: number): OwnerLineData => {
  const today = atDay("2026-11-21");
  const money = per("01.11–21.11"), ads = per("07.11–20.11");
  const spend: AdSpend = { value: 292_500, unit: "eur", period: ads, source: t("numbers.spend.net"), scope: "homestory", parts: [] as never };
  const adL: Num = { value: adLeadsN, unit: "count", period: ads, source: t("numbers.leads.adDeals"), scope: "homestory" };
  const profit = { value: 50_000, unit: "eur", period: money, source: t("numbers.profit.source"), scope: "homestory", label: profitLabel({ cents: 1000, refundable: false, vatAssumed: true, vatCents: 210 }) } as never;
  return {
    received: { value: 141_500, unit: "eur", period: money, source: t("numbers.revenue.total"), scope: "homestory", parts: [] },
    altegioEstimate: { value: 91_500, unit: "eur", period: money, source: t("numbers.revenue.altegio"), scope: "polar", caveat: t("numbers.revenue.altegioCaveat") },
    owed: {
      value: 218_000, unit: "eur", period: today, scope: "homestory", parts: [], lateCents: 102_000, orders: 4,
      source: t("numbers.debt.sourceAll", { list: "HomeStory 2 180 €" }), phrase: clientsOwePhrase(5), caveat: t("numbers.debt.caveat"),
    } as never,
    leads: { value: leadsN, unit: "count", period: money, source: t("numbers.leads.newClients"), scope: "homestory", unanswered: 2 },
    ads: { spend, leads: adL, cost: costPerLead({ ...spend, scope: "homestory" }, adL) },
    profit,
    ranges: { money: money as never, ads: ads as never },
  };
};

describe("LV: плитки цифр без кириллицы", () => {
  it("OwnerLine (плитки и подписи) на lv не содержит кириллицы, числа в формате lv-LV", () => {
    const html = withLocale("lv", () => renderToStaticMarkup(<OwnerLine line={lineModel(build(0, 1), NOW, [{ biz: "homestory", name: "HomeStory", data: build(3, 7) }])} />));
    const s = text(html);
    expect(s).not.toMatch(CY);
    for (const w of ["Saņemts", "Mums parādā", "Jauni pieteikumi", "Reklāma", "Peļņa", "0 jauni pieteikumi", "uz 21.11", "maz pieteikumu (1): cenu rādīsim no 5", "pieņēmums: reklāmas PVN netiek atgūts"]) expect(s).toContain(w);
    expect(s).toContain("Pa uzņēmumiem");
  });

  it("с достаточным числом заявок цена заявки показана без кириллицы", () => {
    const html = withLocale("lv", () => renderToStaticMarkup(<OwnerLine line={lineModel(build(12, 8), NOW)} />));
    expect(text(html)).not.toMatch(CY);
  });

  it("фразы-существительные: lv-склонение (1, 2, 11, 21, 0) и без кириллицы", () => {
    withLocale("lv", () => {
      const all = [0, 1, 2, 11, 21, 25].flatMap((n) => [leadsPhrase(n), clientsOwePhrase(n), ordersPhrase(n), invoicesPhrase(n), paymentsPhrase(n), adLeadsPhrase(n)]);
      for (const p of all) expect(p).not.toMatch(CY);
      expect(leadsPhrase(1)).toBe("1 jauns pieteikums");
      expect(leadsPhrase(21)).toBe("21 jauns pieteikums");
      expect(leadsPhrase(11)).toBe("11 jauni pieteikumi");
      expect(leadsPhrase(0)).toBe("0 jauni pieteikumi");
      expect(clientsOwePhrase(5)).toBe("5 klienti parādā");
    });
  });

  it("итог месяца, названия и подсказки чисел, формат денег", () => {
    withLocale("lv", () => {
      const rows = [{ name: "Polar", resultCents: 10_000, adsCents: 0, resultBeforeAdsCents: 10_000, hasData: true }, { name: "HomeStory", resultCents: -50_000, adsCents: 30_000, resultBeforeAdsCents: -20_000, hasData: true }];
      for (const v of [verdictOf([], 0), verdictOf(rows.slice(0, 1), 10_000), verdictOf(rows, -40_000), verdictOf([{ ...rows[0], resultCents: 5 }, { ...rows[0], name: "HomeStory" }], 1), verdictOf([rows[1]], -50_000), verdictOf([{ ...rows[1], adsCents: 0 }], -50_000)]) expect(v).not.toMatch(CY);
      for (const l of Object.values(NUM_LABELS)) expect(`${l.lv}${l.tipLv}${l.sourceLv}`).not.toMatch(CY);
      expect(eurC(12_345_678)).toBe("123\u00a0456,78 €");
      expect(count(1234567)).toBe("1\u00a0234\u00a0567");
    });
  });

  it("дата над приветствием и метка категории решения на lv", () => {
    withLocale("lv", () => {
      expect(dayLabel(NOW)).toBe("sestdiena, 21. novembris");
      expect(chipLabel("clients")).toBe("Klienti");
      for (const c of ["money", "clients", "content", "ads"] as const) expect(chipLabel(c)).not.toMatch(CY);
    });
  });

  it("RU не изменился", () => {
    withLocale("ru", () => {
      expect(dayLabel(NOW)).toBe("суббота, 21 ноября");
      expect(chipLabel("clients")).toBe("Клиенты");
      expect(leadsPhrase(0)).toBe("0 новых заявок");
      expect(leadsPhrase(3)).toBe("3 новые заявки");
      expect(clientsOwePhrase(5)).toBe("5 клиентов должны");
      expect(atDay("2026-11-21").label).toBe("на 21.11");
      expect(profitLabel({ cents: 1000, refundable: false, vatAssumed: true, vatCents: 210 })).toBe("≈, допущение: НДС с рекламы не возвращается");
    });
  });
});
