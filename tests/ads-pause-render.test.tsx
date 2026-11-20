/** Блок «Если бы ИИ сам ставил на паузу» на экране «Без моего Да»: рисуется, строка и «Передать исполнителю» на месте, в LV без русских слов. */
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {}, refresh: () => {}, replace: () => {} }), usePathname: () => "/autopilot", useSearchParams: () => new URLSearchParams() }));

import { withLocale } from "@/i18n/server";
import { AutoTab, type AutoDTO } from "@/components/autopilot/ai-tabs";
import { lineOf, progressOf } from "@/lib/ads/backtest/view";
import { combine, runPauseBacktest } from "@/lib/ads/backtest/engine";

const base = (adsPause: AutoDTO["adsPause"]): AutoDTO => ({ preset: "normal", presets: [], limits: [], autonomyOn: false, shadow: { line: null, items: [] }, isOwner: true, adsPause });
const rep = combine([{ ...runPauseBacktest({ business: "homestory", campaigns: [], ads: [], targets: [], firstDataDay: null, lastDataDay: null }), n: 40, right: 34, worse: 2, unclear: 4, historyDays: 300, wouldHaveSavedCents: 123_400 }]);

describe("блок автопаузы на экране", () => {
  const dto = (text = "Чтобы ИИ мог сам ставить на паузу, нужно право управления рекламой в Meta"): AutoDTO["adsPause"] => ({
    ...lineOf(rep),
    businesses: [{ business: "homestory", name: "HomeStory", progress: null, exec: { text, handoff: { title: "t", instruction: "i", href: "https://business.facebook.com/settings/system-users", business: "homestory", hkey: "k" }, href: null, hrefLabel: null } }],
  });

  it("ru: строка с числами, подсказка «?» и кнопка «Передать исполнителю»", () => {
    const html = withLocale("ru", () => renderToStaticMarkup(<AutoTab processes={[]} d={base(dto())} />));
    expect(html).toContain("Если бы ИИ сам ставил на паузу убыточное за последние 10 мес.: верно в 34 из 40 случаев");
    expect(html).toContain("нужно право управления рекламой в Meta");
    expect(html).toContain("Передать исполнителю");
    expect(html).toContain('aria-label="Пояснение"');
  });

  it("lv: тот же блок без русских слов", () => {
    const html = withLocale("lv", () => renderToStaticMarkup(<AutoTab processes={[]} d={base(withLocale("lv", () => dto("Lai MI pats varētu likt reklāmu pauzē, vajag tiesības pārvaldīt reklāmu Meta")))} />));
    expect(html).toContain("pareizi 34 no 40 gadījumiem");
    const block = html.slice(html.indexOf("Ja MI pats liktu pauzē"));
    expect(block.slice(0, 600)).not.toMatch(/[А-Яа-яЁё]/);
  });

  it("без блока (нет права смотреть рекламу) экран прежний", () => {
    const html = withLocale("ru", () => renderToStaticMarkup(<AutoTab processes={[]} d={base(null)} />));
    expect(html).not.toContain("Если бы ИИ сам ставил");
  });

  it("мало истории: честная строка, цифр денег нет", () => {
    const r = runPauseBacktest({ business: "homestory", campaigns: [], ads: [], targets: [], firstDataDay: null, lastDataDay: null });
    const few = withLocale("ru", () => lineOf(combine([{ ...r, right: 2, worse: 0, unclear: 1, n: 3, historyDays: 20, targetKnown: true }])));
    expect(few.line).toBe("Пока мало истории: нужно ещё 7 случаев, 40 дн. истории.");
    expect(few.enough).toBe(false);
  });

  it("progressOf: чего не хватает, словами", () => {
    const c = { ok: false, checks: [{ key: "days", ok: false, have: 3, need: 14 }, { key: "precision", ok: false, have: 0.6, need: 0.8 }], moreDays: 11, moreCases: 0 } as never;
    expect(withLocale("ru", () => progressOf(c))).toBe("Чтобы ИИ предложил ставить на паузу сам, нужно: ещё 11 дн. наблюдения, верных случаев не меньше 80 %.");
  });
});
