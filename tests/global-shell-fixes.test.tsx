/** Область «global» (аудит w6): оболочка, подключения, журнал, форматы. */
import { describe, it, expect, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {}, refresh: () => {} }), usePathname: () => "/settings", useSearchParams: () => new URLSearchParams() }));

import { barV2, V2_ITEMS, isV2Active, isAllSectionsActive } from "@/components/nav-config";
import { NAV_ITEMS } from "@/lib/auth/can";
import { IntegrationBanner, bannerShort, type IntegrationIssue } from "@/components/shell/integration-banner";
import { aiStatusView } from "@/components/shell/ai-status";
import { connectionCards, ConnectionCards, type ConnInput } from "@/components/settings/connections";
import { metaState, googleState } from "@/lib/integrations/status";
import { dedupeUnion, type UnionEntry } from "@/lib/autopilot/journal-union";
import { humanCaption } from "@/components/ui/decision-card";
import { keepTogether } from "@/components/ui/num";
import { activeTab } from "@/components/ui/section-tabs";

const ALL = [...NAV_ITEMS];

describe("нижнее меню телефона: рабочий раздел по выбранному бизнесу", () => {
  it("владелец: «Записи» у Polar, «Заказы и сделки» у HomeStory, «ИИ» только при «Все»", () => {
    expect(barV2("owner", ALL, "polar")).toEqual(["today", "clients", "plus", "money", "bookings"]);
    expect(barV2("owner", ALL, "homestory")).toEqual(["today", "clients", "plus", "money", "orders"]);
    expect(barV2("owner", ALL, "all")).toEqual(["today", "clients", "plus", "money", "ai"]);
  });
});

describe("подсветка пункта меню", () => {
  it("/analytics не подсвечивает «Деньги»: подсвечивается «Все разделы»", () => {
    expect(isV2Active(V2_ITEMS.money, "/analytics")).toBe(false);
    expect(isV2Active(V2_ITEMS.money, "/finance/report")).toBe(true);
    expect(isAllSectionsActive("/analytics")).toBe(true);
    expect(isAllSectionsActive("/more")).toBe(true);
    expect(isAllSectionsActive("/finance")).toBe(false);
  });
});

describe("баннер «Реклама Google: данные не обновляются»", () => {
  const issues: IntegrationIssue[] = [{ key: "google", name: "Реклама Google", kind: "stale", since: "2026-11-19T10:00:00Z" }];
  it("на телефоне — одна строка и «Подробнее», полный текст и кнопки в раскрытии; на компьютере — всё в одну линию", () => {
    const html = renderToStaticMarkup(<IntegrationBanner issues={issues} />);
    expect(html).toContain("<details");
    expect(html).toContain("Подробнее");
    expect(html).toContain("truncate");
    expect(html).toContain("Проверить загрузку");
    expect(html).toContain("Передать исполнителю");
    expect(bannerShort(issues)).toMatch(/^Реклама Google: данные не обновляются/);
    expect(bannerShort(issues)).not.toContain("Числа ниже");
  });
  it("без сбоев баннера нет", () => { expect(renderToStaticMarkup(<IntegrationBanner issues={[]} />)).toBe(""); });
});

describe("шапка: одни слова на телефоне и на компьютере", () => {
  const m = { connected: false, paused: false, monthlyCents: 0, spentMonthCents: 0, usedPercent: 0, alertPercent: 80 };
  it("«ИИ не подключён» вместо «ИИ выкл.»", () => {
    const v = aiStatusView(m);
    expect(v.text).toBe("ИИ не подключён");
    expect(v.short).toBe(v.text);
  });
});

describe("статус «подключено»: один источник", () => {
  it("Meta: ключ с правом менять — полный доступ; без права — чтение; без ключа — не подключено", () => {
    expect(metaState({ credential: true, write: true, env: false })).toBe("full");
    expect(metaState({ credential: true, write: false, env: false })).toBe("read");
    expect(metaState({ credential: false, write: false, env: false })).toBe("off");
    expect(googleState({ api: false, data: true })).toBe("read");
    expect(googleState({ api: false, data: false })).toBe("off");
  });
  it("«только чтение» не входит в число «Подключено K из N» (то же число, что «Настройка» на «Сегодня»)", () => {
    const base: ConnInput = { ai: false, telegram: false, metaAds: true, googleAds: true, altegio: false, email: false, instagram: { connected: false }, metaState: "read", googleState: "read" };
    const html = renderToStaticMarkup(<ConnectionCards cards={connectionCards(base)} />);
    expect(html).toContain("Подключено 0 из 7");
    expect(html).toContain("только чтение");
    const full = renderToStaticMarkup(<ConnectionCards cards={connectionCards({ ...base, metaState: "full", googleState: "full" })} />);
    expect(full).toContain("Подключено 2 из 7");
  });
  it("в тексте подключений нет .env, APP_ID и «системного пользователя»", () => {
    const html = renderToStaticMarkup(<ConnectionCards cards={connectionCards({ ai: false, telegram: false, metaAds: false, googleAds: false, altegio: false, email: false, instagram: { connected: false } })} />);
    expect(html).not.toMatch(/\.env|APP_ID|системного пользователя|CAPI/);
  });
});

describe("журнал «Что сделал ИИ»", () => {
  const e = (id: string, at: number, over: Partial<UnionEntry> = {}): UnionEntry => ({ id, origin: "ai_run", at: new Date(at), source: "human", actor: "Вы", title: "ИИ: Собрать контент-план", exec: null, note: null, href: null, ...over });
  it("одинаковые строки в пределах двух минут — одна; разные — остаются", () => {
    const t0 = Date.UTC(2026, 10, 22, 10, 0, 0);
    const out = dedupeUnion([e("a", t0), e("b", t0 + 30_000), e("c", t0 + 10 * 60_000), e("d", t0, { title: "Другое" })]);
    expect(out.map((x) => x.id).sort()).toEqual(["b", "c", "d"]); // «a» и «b» — один и тот же вызов, остаётся более свежая
    expect(out).toHaveLength(3);
  });
});

describe("форматы и подписи", () => {
  it("«Формат: carousel · Язык: LV» по-человечески", () => {
    expect(humanCaption("Формат: carousel · Язык: LV")).toBe("Формат: карусель · Язык: латышский");
  });
  it("сумма не рвётся на «100 100» и «€»", () => {
    expect(keepTogether("100 100 €")).toBe("100 100 €");
    expect(keepTogether("990,67 € → 1 pieteikums")).toContain("990,67 €");
  });
  it("вкладки раздела: активная по пути", () => {
    expect(activeTab("/ads", [{ href: "/marketing", label: "Итог" }, { href: "/ads", label: "Объявления", match: ["/ads"] }])).toBe("/ads");
  });
});
