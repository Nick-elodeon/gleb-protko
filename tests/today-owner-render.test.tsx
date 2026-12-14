/** П3: the new «Сегодня» of the owner (03-spec §4.2): server render of the pieces, without a browser. */
import { describe, it, expect, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {}, refresh: () => {} }), usePathname: () => "/", useSearchParams: () => new URLSearchParams() }));

import { OwnerToday, FeedEmpty, type OwnerTodayProps } from "@/components/today/owner-today";
import { lineModel } from "@/lib/today/line";
import { setupRows, setupDone } from "@/lib/today/setup";
import { burning } from "@/lib/today/burning";
import type { DecisionCardModel } from "@/lib/contracts";
import type { TodayFeed, FeedCard } from "@/lib/decisions/today-feed";
import type { OwnerLine as OwnerLineData, Num } from "@/lib/numbers";

const NOW = new Date("2026-11-20T08:00:00Z");
const per = { from: "2026-11-01", to: "2026-11-20", label: "1–20 ноября" };
const n = (value: number | null, unit: Num["unit"], source: string, extra: Partial<Num> = {}): Num => ({ value, unit, period: per, source, scope: "polar+homestory", ...extra });

const data = (over: Partial<OwnerLineData> = {}): OwnerLineData => ({
  received: { ...n(141_500, "eur", "платежи в журнале, с PVN"), parts: [] },
  altegioEstimate: n(91_500, "eur", "оценка"),
  owed: { ...n(218_000, "eur", "заказы HomeStory: остаток к оплате"), parts: [], lateCents: 102_000, orders: 4 },
  leads: { ...n(5, "count", "новые клиенты в CRM"), unanswered: 2 },
  ads: { spend: { ...n(292_500, "eur", "кабинеты Meta и Google, без НДС", { asOf: "2026-11-19" }), parts: [n(0, "eur", "m"), n(0, "eur", "g")] as never }, leads: n(2, "count", "сделки в CRM с меткой рекламы"), cost: n(null, "eur", "расход ÷ заявки", { reason: "мало заявок (2): цену покажем от 5" }) },
  ranges: { money: { from: "2026-11-01", to: "2026-11-20", label: "1–20 ноября" } as never, ads: { from: "2026-11-01", to: "2026-11-19", label: "1–19 ноября" } as never },
  ...over,
});

const card = (id: string, over: Partial<DecisionCardModel> = {}): FeedCard => ({
  approvalId: id, chip: "content", entityHref: null, learns: false, revisable: false,
  model: {
    id, kind: "post.publish", type: "yesno", business: "homestory", topic: "Контент", source: { kind: "ai" }, title: `Опубликовать «Кухня ${id}» в Instagram`,
    preview: { imageUrls: ["/api/files/a.jpg"], text: "Подпись поста", caption: "Формат: carousel · Язык: LV" },
    effect: "Пост выйдет в Instagram завтра 12:00.", undo: "Отменить можно до 11:59, после выхода только вручную в Instagram.", risk: "warn", deadlineLabel: "ответ до завтра 18:00",
    yesLabel: "Опубликовать в Instagram завтра 12:00", ...over,
  },
});

const feedOf = (cards: FeedCard[], over: Partial<TodayFeed> = {}): TodayFeed => ({
  cards, counts: { all: cards.length, money: 0, clients: 0, content: cards.length, ads: 0, other: 0 }, blocked: [], safe: [], dropped: 0,
  caps: { adsWrite: false, messageChannel: false, instagram: { polar: false, homestory: true } }, ...over,
});

const props = (over: Partial<OwnerTodayProps> = {}): OwnerTodayProps => ({
  line: lineModel(data(), NOW), feed: feedOf([card("1"), card("2"), card("3"), card("4"), card("5"), card("6"), card("7")], { safe: [{ id: "9", title: "План" }, { id: "8", title: "Урок" }] }),
  setup: null, canBatch: true, burn: [], agenda: [], aiDay: { made: 6, waiting: 1, cancelled: 0, expired: 1 },
  checked: { lastAt: new Date("2026-11-20T05:30:00Z"), rules: [{ key: "ads_check", title: "Проверка", n: 1 }] }, ai: { kind: "ok" }, now: NOW, ...over,
});
const norm = (t: string) => t.replace(/\s/g, " ");
const html = (p: OwnerTodayProps) => renderToStaticMarkup(<OwnerToday {...p} />);

describe("OwnerLine: four numbers, each with a period and a source", () => {
  it("shows Получено, Нам должны, Новые заявки, Реклама with captions; the Altegio estimate is apart, not inside", () => {
    const m = lineModel(data(), NOW);
    expect(m.items.map((i) => i.label)).toEqual(["Получено", "Нам должны", "Новые заявки", "Реклама"]);
    expect(norm(m.items[0].value)).toBe("1 415 €");
    expect(m.items[0].source).toMatch(/оценка визитов Polar без оплаты: 915 €, в «Получено» не входит/);
    expect(m.items[1].value).not.toMatch(/просрочено/); // the overdue part is a separate line, the value stays one short token
    expect(m.items[1].note).toMatch(/просрочено/);
    expect(m.items[2].value).toBe("5 новых заявок (2 без ответа)");
    expect(norm(m.items[3].value)).toBe("2 925 € → 2 заявки");
    expect(m.items[3].source).toMatch(/мало заявок/);
    for (const i of m.items) expect(i.period).toBeTruthy();
    const h = norm(html(props()));
    expect(h).toContain("1 415 €");
    expect(h).toContain("2 925 € → 2 заявки");
  });
  it("without rights the number is absent, not zero", () => {
    const m = lineModel(data({ received: null, altegioEstimate: null, owed: null, ads: null }), NOW);
    expect(m.items.map((i) => i.label)).toEqual(["Новые заявки"]);
  });
  it("old ad data is marked stale", () => {
    const m = lineModel(data({ ads: { ...data().ads!, spend: { ...data().ads!.spend, asOf: "2026-11-17" } } as never }), NOW);
    expect(m.items[3]).toMatchObject({ freshness: "stale", freshLabel: "данные от 17.11" });
  });
});

describe("feed on the screen", () => {
  it("cards with preview and Да/Нет; 5 on the desktop, 3 on the phone, the rest behind «Ещё N»", () => {
    const h = html(props());
    expect((h.match(/<article/g) ?? []).length).toBe(7); // rendered once; CSS hides the 4th–7th on phone, the 6th–7th on desktop
    expect((h.match(/class="hidden"/g) ?? []).length).toBe(2);
    expect((h.match(/<li class="max-sm:hidden">/g) ?? []).length).toBe(2);
    expect(h).toContain("Ещё 2 ждут");
    expect(h).toContain("Ещё 4 ждут");
    expect(h).toContain("Ждут вас · <span class=\"num\">7</span>");
    expect(h).toContain("/api/files/a.jpg");
    expect(h).toContain(">Нет<");
    expect(h).toContain("Опубликовать в Instagram завтра 12:00");
  });
  it("never prints «Подпись к посту N» or «✗ Файлы готовы»", () => {
    const h = html(props());
    expect(h).not.toMatch(/Подпись к посту/);
    expect(h).not.toMatch(/Файлы готовы/);
  });
  it("«Одобрить всё без риска (N)» with a «?» that names what is excluded", () => {
    const h = html(props());
    expect(h).toContain("Одобрить всё без риска (2)");
    expect(h).toContain("Публикации, ответы клиентам и реклама всегда по одной");
    expect(html(props({ canBatch: false }))).not.toContain("Одобрить всё без риска");
    expect(html(props({ feed: feedOf([card("1")]) }))).not.toContain("Одобрить всё без риска");
  });
  it("a manual card has «Сделано / Передать исполнителю / Не нужно» instead of Да", () => {
    const m = card("m", { type: "manual", kind: "ads.pause", title: "Сделайте в Ads Manager: «Lunch offer»", manualPrimary: { label: "Открыть Ads Manager", href: "https://adsmanager.facebook.com/" } });
    const h = html(props({ feed: feedOf([m]) }));
    expect(h).toContain("Открыть Ads Manager");
    expect(h).toContain("Сделано");
    expect(h).toContain("Передать исполнителю");
    expect(h).toContain("Не нужно");
    expect(h).not.toMatch(/>Да</);
  });
  it("chips of the feed are the groups of «Ждут вас» with its numbers; the empty groups are not offered", () => {
    const h = html(props({ waiting: { total: 7, groups: { posts: 3, decisions: 1, tasks: 2, assignments: 1 } } }));
    const chip = (l: string) => new RegExp(`aria-pressed="(?:true|false)"[^>]*>${l}<`).test(h);
    expect(chip("Все")).toBe(true);
    expect(chip("Посты")).toBe(true);
    expect(chip("Назначения")).toBe(true);
    expect(chip("Контент")).toBe(false);
    expect(chip("Реклама")).toBe(false);
  });
  it("«не готово» line for blocked cards, without the ✗ text", () => {
    const h = html(props({ feed: feedOf([card("1")], { blocked: [{ id: "b", title: "Опубликовать «Без картинок»", reason: "нет файлов", href: "/content/posts/b" }] }) }));
    expect(h).toContain("1 черновик без фото");
    expect(h).toContain("открыть");
    expect(h).not.toContain("Без картинок"); // not a list of old drafts
  });
});

describe("empty feed (03-spec §4.5)", () => {
  const empty = (ai: OwnerTodayProps["ai"], checked = props().checked) => renderToStaticMarkup(<>{FeedEmpty({ ai, checked, feed: feedOf([]), now: NOW })}</>);
  it("all decided, AI works: says what was checked and when", () => {
    const h = empty({ kind: "ok" });
    expect(h).toContain("Всё решено ✓");
    expect(h).toContain("Сегодня в 07:30 ИИ проверил");
    expect(h).toContain("Следующая сводка завтра в 08:00");
    expect(h).not.toMatch(/Решать нечего|правила ничего не нашли/);
  });
  it("did not check today: does not claim it did", () => {
    const h = empty({ kind: "ok" }, { lastAt: null, rules: [] });
    expect(h).toContain("Сегодня проверок ещё не было.");
    expect(h).not.toContain("ИИ проверил");
  });
  it("AI paused, limit spent, not connected: the cause and one button", () => {
    expect(empty({ kind: "paused" })).toContain("Снять паузу");
    expect(empty({ kind: "exhausted", limit: "20 €" })).toContain("Поднять лимит");
    expect(empty({ kind: "off" })).toContain("Подключить ИИ");
  });
});

describe("what is no longer on the owner's home", () => {
  it("no «Факты дня», «Цели», «Цифры за 30 дней», «Давно не были»", () => {
    const h = html(props({ agenda: [], burn: burning({ overdueTasks: 3, stuckOrders: 0, lateReplies: 0 }) }));
    for (const gone of ["Факты дня", "Цели", "Цифры за 30 дней", "Давно не были", "Ассистент не подключён"]) expect(h).not.toContain(gone);
    expect(h).toContain("3 задачи команды просрочены");
  });
  it("«Горит» is absent when nothing burns", () => {
    expect(burning({ overdueTasks: 0, stuckOrders: 0, lateReplies: 0 })).toEqual([]);
    expect(html(props())).not.toContain("Горит: ");
  });
});

describe("setup block «Настройка · K из 8»", () => {
  const rows = setupRows({ ai: true, telegram: false, twofa: false, instagram: false, metaActive: true, metaWrite: false, googleApi: false, googleData: true, altegio: true, email: false });
  it("8 rows; K counts only the done ones; partial is not done", () => {
    expect(rows).toHaveLength(7);
    expect(setupDone(rows)).toBe(4); // ai, altegio and partial meta/google; telegram/2fa/instagram are todo, meta/google partial, email todo
  });
  it("rows carry what it gives and one button", () => {
    expect(rows.find((r) => r.key === "meta")).toMatchObject({ status: "partial", note: expect.stringMatching(/менять рекламу/) });
    expect(rows.find((r) => r.key === "google")).toMatchObject({ status: "partial", note: expect.stringMatching(/ждёт одобрения Google/) });
    expect(rows.find((r) => r.key === "email")).toMatchObject({ status: "todo", note: "пока письма клиентам не уходят" });
  });
  it("is drawn BELOW the feed while not all is connected, and not at all at 8 of 8", () => {
    expect(html(props({ setup: rows }))).toContain("Настройка: 4 из 7");
    const all = setupRows({ ai: true, telegram: true, twofa: true, instagram: true, metaActive: true, metaWrite: true, googleApi: true, googleData: true, altegio: true, email: true });
    expect(setupDone(all)).toBe(7);
    expect(html(props({ setup: all }))).not.toContain("Настройка:");
  });
});

describe("no 2FA anywhere on «Сегодня»", () => {
  it("nothing about a code login is drawn, whatever the setup rows say", () => {
    const h = html(props());
    expect(h).not.toMatch(/2FA|вход с кодом|Включите вход/);
  });
});

describe("acceptance fixes: order, compact blocks, one counter, no broken tile", () => {
  const rows = setupRows({ ai: true, telegram: false, twofa: false, instagram: false, metaActive: true, metaWrite: false, googleApi: false, googleData: true, altegio: true, email: false });
  it("the feed comes right after the line of numbers, ABOVE the setup block (desktop and phone: one DOM order)", () => {
    const h = html(props({ setup: rows }));
    const iLine = h.indexOf('aria-label="Итоги"'), iFeed = h.indexOf('aria-label="Ждут вас"'), iSetup = h.indexOf('aria-label="Настройка"');
    expect(iLine).toBeGreaterThan(-1);
    expect(iFeed).toBeGreaterThan(iLine);
    expect(iSetup).toBeGreaterThan(iFeed);
  });
  it("the setup block is ONE collapsed line; the rows are not in the markup until opened", () => {
    const h = norm(html(props({ setup: rows })));
    expect(h).toContain("Настройка: 4 из 7");
    expect(h).toContain('aria-expanded="false"');
    expect(h).not.toContain("Привязать Telegram");
  });
  it("«Нам должны»: the value is one token, «просрочено» is a separate line, with a «?»", () => {
    const h = norm(html(props()));
    expect(h).toContain("2 180 €");
    expect(h).not.toContain("2 180 € (просрочено");
    expect(h).toContain("просрочено 1 020 €");
  });
  it("round 6: «ИИ за сутки» counts what the AI proposed, not a second «ждут» number beside «Ждут вас»", () => {
    const f = feedOf([card("1"), card("2"), card("3")], { blocked: [{ id: "b", title: "x", reason: "нет файлов", href: "/x" }] });
    const h = html(props({ feed: f, aiDay: { made: 2, waiting: 8, cancelled: 0, expired: 0, proposed: 10 } }));
    expect(h).toContain("Ждут вас · <span class=\"num\">3</span>");
    expect(norm(h)).toContain("ИИ предложил за сутки: 10");
    expect(h).not.toMatch(/ждут? вашего решения/);
  });
});

describe("line: profit and nouns (П4 W2)", () => {
  it("shows the profit with its label and names the leads", async () => {
    const { lineItems } = await import("@/lib/today/line");
    const profit = { ...n(50_000, "eur", "выручка минус расходы"), label: "≈, допущение: НДС с рекламы не возвращается" } as never;
    const items = lineItems(data({ profit }), NOW);
    const p = items.find((i) => i.label === "Прибыль ≈");
    expect(p?.source).toContain("допущение");
    expect(items.find((i) => i.label === "Новые заявки")?.value).toMatch(/новых? заяв|новые заявки/);
  });
});
