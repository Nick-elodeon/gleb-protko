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
  approvalId: id, chip: "content", entityHref: null,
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
  setup: null, banner: null, canBatch: true, burn: [], agenda: [], aiDay: { made: 6, waiting: 1, cancelled: 0, expired: 1 },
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
    expect(m.items[2].value).toBe("5 (2 без ответа)");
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
    expect(h).toContain("Ждёт вас · <span class=\"num\">7</span>");
    expect(h).toContain("/api/files/a.jpg");
    expect(h).toContain(">Нет<");
    expect(h).toContain("Опубликовать в Instagram завтра 12:00");
  });
  it("never prints «Подпись к посту N» or «✗ Файлы готовы»", () => {
    const h = html(props());
    expect(h).not.toMatch(/Подпись к посту/);
    expect(h).not.toMatch(/Файлы готовы/);
  });
  it("«Одобрить безопасные (N)» with a «?» that names what is excluded", () => {
    const h = html(props());
    expect(h).toContain("Одобрить безопасные (2)");
    expect(h).toContain("Публикации, ответы клиентам и реклама всегда по одной");
    expect(html(props({ canBatch: false }))).not.toContain("Одобрить безопасные");
    expect(html(props({ feed: feedOf([card("1")]) }))).not.toContain("Одобрить безопасные");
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
  it("chips of the feed; the empty sections are not offered", () => {
    const h = html(props());
    const chip = (l: string) => new RegExp(`aria-pressed="(?:true|false)"[^>]*>${l}<`).test(h);
    expect(chip("Все")).toBe(true);
    expect(chip("Контент")).toBe(true);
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
  const rows = setupRows({ ai: true, telegram: false, twofa: false, instagram: false, metaActive: true, metaWrite: false, googleApi: false, googleData: true, altegio: true, whatsapp: false });
  it("8 rows; K counts only the done ones; partial is not done", () => {
    expect(rows).toHaveLength(8);
    expect(setupDone(rows)).toBe(2); // ai and altegio; telegram/2fa/instagram are todo, meta/google partial, whatsapp todo
  });
  it("rows carry what it gives and one button", () => {
    expect(rows.find((r) => r.key === "meta")).toMatchObject({ status: "partial", note: expect.stringMatching(/ads_management/) });
    expect(rows.find((r) => r.key === "google")).toMatchObject({ status: "partial", note: expect.stringMatching(/ждёт одобрения Google/) });
    expect(rows.find((r) => r.key === "whatsapp")).toMatchObject({ status: "todo", note: "пока отправляете вы" });
    expect(rows.find((r) => r.key === "twofa")!.action).toMatchObject({ label: expect.stringMatching(/Включить/) });
  });
  it("is drawn BELOW the feed while not all is connected, and not at all at 8 of 8", () => {
    expect(html(props({ setup: rows }))).toContain("Настройка: 2 из 8");
    const all = setupRows({ ai: true, telegram: true, twofa: true, instagram: true, metaActive: true, metaWrite: true, googleApi: true, googleData: true, altegio: true, whatsapp: true });
    expect(setupDone(all)).toBe(8);
    expect(html(props({ setup: all }))).not.toContain("Настройка:");
  });
});

describe("2FA banner", () => {
  it("is drawn when show", () => {
    const h = html(props({ banner: { show: true, title: "Включите вход с кодом (2FA)", text: "Защита", cta: { label: "Включить", href: "/settings#security" } } }));
    expect(h).toContain("Включите вход с кодом (2FA)");
    expect(html(props({ banner: { show: false, title: "", text: "", cta: { label: "", href: "" } } }))).not.toContain("Включите вход");
  });
});

describe("acceptance fixes: order, compact blocks, one counter, no broken tile", () => {
  const rows = setupRows({ ai: true, telegram: false, twofa: false, instagram: false, metaActive: true, metaWrite: false, googleApi: false, googleData: true, altegio: true, whatsapp: false });
  const banner = { show: true, title: "Включите вход с кодом", text: "Без него нельзя снять стоп.", cta: { label: "Включить", href: "/settings#twofa" } };
  it("the feed comes right after the line of numbers, ABOVE the setup block and the 2FA banner (desktop and phone: one DOM order)", () => {
    const h = html(props({ setup: rows, banner }));
    const iLine = h.indexOf('aria-label="Итоги"'), iFeed = h.indexOf('aria-label="Ждёт вас"'), iSetup = h.indexOf('aria-label="Настройка"'), iBanner = h.indexOf("Включите вход с кодом");
    expect(iLine).toBeGreaterThan(-1);
    expect(iFeed).toBeGreaterThan(iLine);
    expect(iSetup).toBeGreaterThan(iFeed);
    expect(iBanner).toBeGreaterThan(iFeed);
  });
  it("the setup block is ONE collapsed line; the rows are not in the markup until opened", () => {
    const h = norm(html(props({ setup: rows })));
    expect(h).toContain("Настройка: 2 из 8");
    expect(h).toContain('aria-expanded="false"');
    expect(h).not.toContain("Привязать Telegram");
  });
  it("the 2FA banner is one line: a title and a link, the long text only in the tooltip attribute", () => {
    const h = html(props({ banner }));
    expect(h).toContain("Включить");
    expect(h).not.toContain("<div class=\"text-small text-ink-2\">Без него");
  });
  it("«Нам должны»: the value is one token, «просрочено» is a separate line, with a «?»", () => {
    const h = norm(html(props()));
    expect(h).toContain("2 180 €");
    expect(h).not.toContain("2 180 € (просрочено");
    expect(h).toContain("просрочено 1 020 €");
  });
  it("«ИИ за сутки — ждёт вашего шага» equals «Ждёт вас» (ready cards); not ready ones are named apart", () => {
    const f = feedOf([card("1"), card("2"), card("3")], { blocked: [{ id: "b", title: "x", reason: "нет файлов", href: "/x" }] });
    const h = html(props({ feed: f, aiDay: { made: 0, waiting: 8, cancelled: 0, expired: 0 } }));
    expect(h).toContain("Ждёт вас · <span class=\"num\">3</span>");
    expect(norm(h)).toMatch(/3 предложения ждут вашего решения \(ещё 1 готовятся\)/);
    expect(h).not.toMatch(/8 предложений ждут вашего решения/);
  });
});
