import { describe, expect, it } from "vitest";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { orderNextStep, orderBlockers, type OrderStepInput } from "@/lib/orders/next-step";
import { EntityHeader } from "@/components/entity/header";
import { Stepper, stepperText } from "@/components/entity/stepper";
import { NextStep } from "@/components/entity/next-step";
import { EntityChip } from "@/components/entity/chip";
import { pickTab } from "@/components/entity/tab-key";

const now = new Date("2026-11-16T10:00:00Z");
const base: OrderStepInput = { kind: "sewing", stage: "measure", measured: false, quote: null, totalCents: 92000, paidCents: 0, prepaidCents: 0, fabricStatus: null, now };
const daysAgo = (n: number) => new Date(now.getTime() - n * 86_400_000);

/** 9 опорных состояний SPEC §3.9 → правильная главная кнопка. */
const FIXTURES: [string, Partial<OrderStepInput>, string, string][] = [
  ["нет замера", {}, "record_measure", "Записать замер"],
  ["замер есть, КП нет", { measured: true, stage: "quote" }, "build_quote", "Собрать КП"],
  ["КП отправлено 4 дня назад", { measured: true, stage: "quote", quote: { status: "sent", sentAt: daysAgo(4) } }, "remind_quote", "Напомнить про КП"],
  ["КП принято", { measured: true, stage: "quote", quote: { status: "accepted", sentAt: daysAgo(5) } }, "request_prepay", "Запросить предоплату"],
  ["предоплата есть, ткань не заказана", { measured: true, stage: "prepaid", quote: { status: "accepted", sentAt: daysAgo(5) }, prepaidCents: 46000, paidCents: 46000, fabricStatus: "none" }, "mark_fabric_ordered", "Отметить заказ ткани"],
  ["ткань пришла", { measured: true, stage: "prepaid", quote: { status: "accepted", sentAt: daysAgo(9) }, prepaidCents: 46000, paidCents: 46000, fabricStatus: "arrived" }, "to_sewing", "Передать в пошив"],
  ["готово", { measured: true, stage: "ready", quote: { status: "accepted", sentAt: null }, paidCents: 46000, prepaidCents: 46000, fabricStatus: "cut" }, "arrange_delivery", "Согласовать доставку и монтаж"],
  ["монтаж выполнен, долг", { measured: true, stage: "delivery", paidCents: 46000, prepaidCents: 46000 }, "collect_payment", "Получить доплату"],
  ["закрыт", { measured: true, stage: "done", paidCents: 92000, prepaidCents: 46000 }, "ask_review", "Попросить отзыв"],
];

describe("orderNextStep: 9 состояний", () => {
  for (const [name, patch, key, label] of FIXTURES) {
    it(name, () => {
      const r = orderNextStep({ ...base, ...patch });
      expect(r.key).toBe(key);
      expect(r.label).toBe(label);
      expect(r.situation.length).toBeGreaterThan(5);
    });
  }
  it("детерминированно: тот же вход — тот же ответ", () => {
    for (const [, patch] of FIXTURES) expect(orderNextStep({ ...base, ...patch })).toEqual(orderNextStep({ ...base, ...patch }));
  });
  it("КП отправлено вчера — ждём, напоминание ещё не главное", () => {
    expect(orderNextStep({ ...base, measured: true, quote: { status: "sent", sentAt: daysAgo(1) } }).key).toBe("quote_waiting");
  });
  it("ровно 3 дня — напомнить", () => {
    expect(orderNextStep({ ...base, measured: true, quote: { status: "sent", sentAt: daysAgo(3) } }).key).toBe("remind_quote");
  });
  it("черновик КП → отправить; отклонено → новая версия; ткань в пути", () => {
    expect(orderNextStep({ ...base, measured: true, quote: { status: "draft", sentAt: null } }).key).toBe("send_quote");
    expect(orderNextStep({ ...base, measured: true, quote: { status: "declined", sentAt: daysAgo(2) } }).key).toBe("new_quote_version");
    expect(orderNextStep({ ...base, measured: true, quote: { status: "accepted", sentAt: null }, prepaidCents: 1, paidCents: 1, fabricStatus: "ordered" }).key).toBe("mark_fabric_arrived");
  });
  it("доставка без долга — закрыть; отменён — вернуть", () => {
    expect(orderNextStep({ ...base, stage: "delivery", paidCents: 92000 }).key).toBe("close_order");
    expect(orderNextStep({ ...base, stage: "cancelled" }).key).toBe("reopen");
  });
  it("химчистка: забор не назначен → назначить; назначен → забрали; в работе → готовность", () => {
    expect(orderNextStep({ ...base, kind: "cleaning", stage: "new" }).key).toBe("set_pickup");
    expect(orderNextStep({ ...base, kind: "cleaning", stage: "new", pickupAt: now }).key).toBe("picked_up");
    expect(orderNextStep({ ...base, kind: "cleaning", stage: "in_work" }).key).toBe("mark_ready");
  });
  it("сумма долга в ситуации — в евро", () => {
    expect(orderNextStep({ ...base, stage: "done", paidCents: 50000 }).situation).toContain("420 €");
  });
});

describe("orderBlockers", () => {
  it("предоплаты нет на этапе пошива", () => {
    expect(orderBlockers({ ...base, measured: true, stage: "in_work", fabricStatus: "arrived", assigneeId: "u" })).toEqual(["Нет предоплаты"]);
  });
  it("просрочен срок, ткань не пришла", () => {
    const b = orderBlockers({ ...base, measured: true, stage: "in_work", prepaidCents: 1, paidCents: 1, fabricStatus: "ordered", dueAt: daysAgo(1), assigneeId: "u" });
    expect(b).toContain("Ткань ещё не пришла"); expect(b).toContain("Срок готовности прошёл");
  });
  it("закрытый заказ ничем не заблокирован", () => {
    expect(orderBlockers({ ...base, stage: "done", dueAt: daysAgo(10), assigneeId: null })).toEqual([]);
  });
});

describe("1D.1: компоненты карточки (снапшоты)", () => {
  it("EntityHeader: крошки, номер, статус, чипы, действия", () => {
    const html = renderToStaticMarkup(h(EntityHeader, { title: "Ilze Siliņa · Пошив", number: "№1047", status: h("span", null, "КП"), meta: h("span", null, "HS"), actions: h("button", null, "⋯"), back: { href: "/orders", label: "Заказы" } }));
    expect(html).toMatchSnapshot();
    expect(html).toContain('href="/orders"'); expect(html).toContain("№1047");
  });
  it("Stepper: текст «Этап N из M» и сегменты", () => {
    const steps = [{ key: "a", label: "Новый" }, { key: "b", label: "Замер" }, { key: "c", label: "КП" }];
    expect(stepperText(steps, "b").text).toBe("Этап 2 из 3: Замер → КП");
    expect(stepperText(steps, "c").text).toBe("Этап 3 из 3: КП");
    const html = renderToStaticMarkup(h(Stepper, { steps, current: "b" }));
    expect(html).toMatchSnapshot();
    expect(html).toContain('aria-current="step"');
    expect(renderToStaticMarkup(h(Stepper, { steps, current: "b", compact: true }))).not.toContain("<ol");
  });
  it("NextStep: одна главная кнопка, «Другое», «Почему»", () => {
    const html = renderToStaticMarkup(h(NextStep, { situation: "Замера ещё нет.", primary: { label: "Записать замер", href: "?tab=measure" }, others: [{ label: "Задача по заказу", href: "#" }], why: "Без размеров нельзя собрать КП." }));
    expect(html).toMatchSnapshot();
    expect(html.match(/btn-primary/g)?.length).toBe(1);
    expect(html).toContain("Другое"); expect(html).toContain("Почему");
  });
  it("NextStep без действий — только ситуация", () => {
    const html = renderToStaticMarkup(h(NextStep, { situation: "Заказ закрыт." }));
    expect(html).not.toContain("btn-primary");
  });
  it("EntityChip: ссылка на карточку по типу", () => {
    const html = renderToStaticMarkup(h(EntityChip, { type: "deal", id: "d1", label: "Шторы в гостиную" }));
    expect(html).toContain('href="/crm/deals/d1"'); expect(html).toContain("Сделка");
    expect(renderToStaticMarkup(h(EntityChip, { type: "booking", id: "m_1", label: "Сауна" }))).toContain("/bookings?booking=m_1");
  });
  it("pickTab: неизвестная вкладка → первая", () => {
    expect(pickTab("files", ["overview", "files"] as const)).toBe("files");
    expect(pickTab("zzz", ["overview", "files"] as const)).toBe("overview");
    expect(pickTab(undefined, ["overview", "files"] as const)).toBe("overview");
  });
});
