import { describe, expect, it } from "vitest";
import {
  menuV2, barV2, BOTTOM_BAR_V2, MENU_V2, V2_ITEMS, SECTIONS_V2, sectionForV2, allSections, ALL_SECTIONS, isV2Active, isInMoreV2,
  CREATE_ACTIONS_V2, goActionsV2, type V2Id,
} from "@/components/nav-config";
import { NAV_ITEMS, can, type CanSession } from "@/lib/auth/can";
import { visibleNav } from "@/lib/nav-role";
import type { Session } from "@/lib/auth";
import { FEATURE_DEFAULTS } from "@/lib/auth/flags";

const ALL = [...NAV_ITEMS];
const labels = (xs: { label: string }[]) => xs.map((x) => x.label);

function session(role: Session["role"], job: Session["job"], over: Partial<Session> = {}): Session {
  return {
    userId: "u1", role, name: "Тест", job, businesses: ["polar", "homestory"],
    flags: { finance: role === "owner", health: role === "owner", export: false, approve: role === "owner" }, approveLimitCents: null,
    features: { ...FEATURE_DEFAULTS, "ui.owner_v2": true }, ...over,
  };
}
const menuFor = (s: Session, scope: "all" | "polar" | "homestory" = "all") => {
  const bar = s.role === "viewer" ? "viewer" : (s.job as "owner");
  return menuV2(bar, visibleNav(s), scope);
};

describe("ui.owner_v2: флаг", () => {
  it("по умолчанию выключен", () => { expect(FEATURE_DEFAULTS["ui.owner_v2"]).toBe(false); });
});

describe("меню владельца (D1, §3.1)", () => {
  it("4 главных пункта + «Ещё»: не больше 5 вместе с «Ещё»", () => {
    const m = menuV2("owner", ALL, "all");
    expect(labels(m.main)).toEqual(["Сегодня", "Клиенты", "Деньги", "Что сделал ИИ"]);
    expect(m.main.length + 1).toBeLessThanOrEqual(5);
  });
  it("в «Ещё»: Контент, Реклама, Задачи, Записи · Polar, Заказы и сделки · HomeStory", () => {
    expect(labels(menuV2("owner", ALL, "all").more)).toEqual(["Контент", "Реклама", "Задачи", "Записи · Polar", "Заказы и сделки · HomeStory"]);
  });
  it("Записи видны только при Polar/Все, Заказы — при HomeStory/Все", () => {
    expect(labels(menuV2("owner", ALL, "polar").more)).toEqual(["Контент", "Реклама", "Задачи", "Записи · Polar"]);
    expect(labels(menuV2("owner", ALL, "homestory").more)).toEqual(["Контент", "Реклама", "Задачи", "Заказы и сделки · HomeStory"]);
  });
  it("адреса пунктов — §3.1", () => {
    const h = (id: V2Id) => V2_ITEMS[id].href;
    expect([h("today"), h("clients"), h("money"), h("ai"), h("content"), h("ads"), h("tasks"), h("bookings"), h("orders")])
      .toEqual(["/", "/inbox", "/finance/report", "/autopilot", "/content/plan", "/marketing", "/tasks", "/bookings", "/orders"]);
  });
  it("нижняя панель телефона: Сегодня · Клиенты · + · Деньги · ИИ", () => {
    expect(BOTTOM_BAR_V2.owner).toEqual(["today", "clients", "plus", "money", "ai"]);
    expect(barV2("owner", ALL, "all")).toEqual(["today", "clients", "plus", "money", "ai"]);
  });
  it("без права на раздел пункта нет вообще", () => {
    expect(labels(menuV2("owner", ALL.filter((x) => x !== "money" && x !== "autopilot"), "all").main)).toEqual(["Сегодня", "Клиенты"]);
    expect(barV2("owner", ALL.filter((x) => x !== "money"), "all")).toEqual(["today", "clients", "plus", "ai"]);
  });
  it("у всех пунктов существует ключ прав nav.*", () => {
    for (const it of Object.values(V2_ITEMS)) expect(NAV_ITEMS as readonly string[], it.id).toContain(it.needs);
  });
  it("названия без запрещённых слов (§3.5)", () => {
    const all = [...Object.values(V2_ITEMS).map((i) => i.label), ...CREATE_ACTIONS_V2.map((a) => a.label), ...goActionsV2(ALL, "all").map((a) => a.label)].join(" | ");
    for (const bad of ["ИИ-помощник", "Продвижение", "Лаборатория", "Для специалиста", "Апрув", "Переписка", "Автопилот", "Маркетинг"]) expect(all).not.toContain(bad);
  });
});

describe("меню по роли (§3.2) через настоящий can()", () => {
  it("владелец (Глеб)", () => { expect(labels(menuFor(session("owner", "owner")).main)).toEqual(["Сегодня", "Клиенты", "Деньги", "Что сделал ИИ"]); });
  it("SMM: Сегодня · Контент · Реклама · Задачи", () => {
    expect(labels(menuFor(session("staff", "smm")).main)).toEqual(["Сегодня", "Контент", "Реклама", "Задачи"]);
    expect(BOTTOM_BAR_V2.smm).toEqual(["today", "content", "plus", "ads", "more"]);
  });
  it("админ Polar: Сегодня · Записи · Клиенты · Задачи", () => {
    const s = session("manager", "admin", { businesses: ["polar"] });
    expect(labels(menuFor(s, "polar").main)).toEqual(["Сегодня", "Записи · Polar", "Клиенты", "Задачи"]);
    expect(BOTTOM_BAR_V2.admin).toEqual(["today", "bookings", "clients", "plus", "more"]);
  });
  it("менеджер HS: Деньги только с флагом finance", () => {
    const s = session("manager", "manager", { businesses: ["homestory"] });
    expect(labels(menuFor(s, "homestory").main)).toEqual(["Сегодня", "Клиенты", "Заказы и сделки · HomeStory", "Задачи"]);
    const f = session("manager", "manager", { businesses: ["homestory"], flags: { finance: true, health: false, export: false, approve: false } });
    expect(labels(menuFor(f, "homestory").main)).toContain("Деньги");
  });
  it("мастер: Сегодня · Задачи · Заказы, внизу «Камера»", () => {
    expect(labels(menuFor(session("staff", "master")).main)).toEqual(["Сегодня", "Задачи", "Заказы и сделки · HomeStory"]);
    expect(BOTTOM_BAR_V2.master).toEqual(["today", "tasks", "camera", "orders", "more"]);
  });
  it("у не-владельцев «Ещё» пусто (там только «Все разделы»), у всех главных пунктов ≤5", () => {
    for (const r of ["manager", "admin", "master", "smm", "viewer"] as const) { expect(MENU_V2[r].more, r).toEqual([]); expect(MENU_V2[r].main.length, r).toBeLessThanOrEqual(5); }
  });
  it("can() и меню согласованы: SMM не видит Клиентов и Деньги", () => {
    const s = session("staff", "smm");
    expect(can(s as CanSession, "nav.clients")).toBe(false);
    expect(labels(menuFor(s).main)).not.toContain("Деньги");
  });
});

describe("подсветка пунктов", () => {
  const on = (id: V2Id, p: string) => isV2Active(V2_ITEMS[id], p);
  it("«Сегодня» держит /decisions, но не весь сайт", () => { expect(on("today", "/")).toBe(true); expect(on("today", "/decisions")).toBe(true); expect(on("today", "/inbox")).toBe(false); });
  it("дочерние адреса", () => {
    expect(on("money", "/finance/invoices/abc")).toBe(true);
    expect(on("clients", "/crm/contacts/1")).toBe(true);
    expect(on("orders", "/crm/deals")).toBe(true);
    expect(on("ads", "/lab/5")).toBe(true);
    expect(on("content", "/content/studio")).toBe(true);
    expect(on("ai", "/autopilot/ai")).toBe(true);
  });
  it("«Ещё» раскрыто, когда открыт раздел из него", () => {
    const more = menuV2("owner", ALL, "all").more;
    expect(isInMoreV2(more, "/content/pool")).toBe(true);
    expect(isInMoreV2(more, "/finance")).toBe(false);
  });
});

describe("«Все разделы» строятся из конфига и прав", () => {
  const yes = () => true;
  it("владелец видит всё по своему бизнесу", () => {
    const ids = allSections(ALL, "all", FEATURE_DEFAULTS, yes).map((s) => s.id);
    expect(ids).toEqual(ALL_SECTIONS.map((s) => s.id));
  });
  it("права: без finance.read нет «Банк» и «Все цифры»; без флага нет «Банк»", () => {
    const rows = (can: (a: string) => boolean, f = FEATURE_DEFAULTS) => allSections(ALL, "all", f, can).find((s) => s.id === "money")!.rows.map((r) => r.label);
    expect(rows(yes)).toContain("Банк");
    expect(rows(() => false)).not.toContain("Банк");
    expect(rows(() => false)).not.toContain("Все цифры");
    expect(rows(yes, { ...FEATURE_DEFAULTS, "money.bank": false })).not.toContain("Банк");
  });
  it("раздел без доступных строк не рисуется; «Что попробовать» требует права на nav.lab", () => {
    const ids = (a: typeof ALL) => allSections(a, "all", FEATURE_DEFAULTS, yes);
    expect(ids(ALL.filter((x) => x !== "money")).map((s) => s.id)).not.toContain("money");
    expect(ids(ALL.filter((x) => x !== "lab")).find((s) => s.id === "ads")!.rows.map((r) => r.label)).not.toContain("Что попробовать");
  });
  it("бизнес-фильтр: при Polar нет заказов HS", () => {
    const ids = allSections(ALL, "polar", FEATURE_DEFAULTS, yes).map((s) => s.id);
    expect(ids).toContain("bookings"); expect(ids).not.toContain("orders");
  });
  it("SMM видит Контент и Рекламу, но не Деньги", () => {
    const s = session("staff", "smm");
    const ids = allSections(visibleNav(s), "all", s.features, (a) => can(s as CanSession, a as never)).map((x) => x.id);
    expect(ids).toEqual(expect.arrayContaining(["content", "ads", "tasks"]));
    expect(ids).not.toContain("money");
  });
});

describe("вкладки разделов (§3.1): один уровень, ≤5", () => {
  it("число вкладок и порядок", () => {
    for (const s of SECTIONS_V2) expect(s.tabs.length, s.id).toBeLessThanOrEqual(5);
    expect(labels(SECTIONS_V2.find((s) => s.id === "money")!.tabs)).toEqual(["Итог месяца", "Платежи и долги", "Счета", "Расходы"]);
    expect(labels(SECTIONS_V2.find((s) => s.id === "ai")!.tabs)).toEqual(["Журнал", "Без моего «Да»", "Чему научился", "Расход ИИ"]);
    expect(labels(SECTIONS_V2.find((s) => s.id === "ads")!.tabs)).toEqual(["Итог", "Объявления", "Что попробовать", "Рассылки", "Отзывы"]);
  });
  it("панель только на страницах-списках", () => {
    expect(sectionForV2("/finance/report")?.id).toBe("money");
    expect(sectionForV2("/inbox")?.id).toBe("clients");
    expect(sectionForV2("/inbox/abc")).toBeNull();
    expect(sectionForV2("/tasks")).toBeNull();
  });
});
