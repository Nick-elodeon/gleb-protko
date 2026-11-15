/** 1A.3: parseQuickAdd on 30 fixture phrases (RU / LV / EN), Europe/Riga, crossing midnight. Pure, no DB. */
import { describe, it, expect } from "vitest";
import { formatInTimeZone } from "date-fns-tz";
import { parseQuickAdd, matchUser, type QuickAddUser } from "@/lib/quickadd";

const users: QuickAddUser[] = [
  { id: "u-anna", name: "Анна" }, { id: "u-igor", name: "Игорь" }, { id: "u-gleb", name: "Глеб Протько" },
  { id: "u-marta", name: "Marta" }, { id: "u-john", name: "John" },
];
// Wednesday 18 Nov 2026, 10:00 Riga (UTC+2).
const NOW = new Date("2026-11-18T08:00:00Z");
const riga = (d?: Date) => (d ? formatInTimeZone(d, "Europe/Riga", "yyyy-MM-dd HH:mm") : undefined);

type Case = { text: string; title: string; due?: string; assignee?: string; priority?: string; business?: string; refs?: string[]; now?: Date };
const CASES: Case[] = [
  // RU
  { text: "Позвонить Беловой завтра 15:00 @Анна !высокий", title: "Позвонить Беловой", due: "2026-11-19 15:00", assignee: "u-anna", priority: "high" },
  { text: "Купить ткань пт", title: "Купить ткань", due: "2026-11-20 18:00" },
  { text: "Отправить КП до 12", title: "Отправить КП", due: "2026-11-18 12:00" },
  { text: "Замер у Ирины через 2 дня в 10:30", title: "Замер у Ирины", due: "2026-11-20 10:30" },
  { text: "Анне: перезвонить клиенту", title: "перезвонить клиенту", assignee: "u-anna" },
  { text: "Игорь, привезти карниз в четверг", title: "привезти карниз", due: "2026-11-19 18:00", assignee: "u-igor" },
  { text: "Проверить оплату #1047 !!", title: "Проверить оплату", priority: "high", refs: ["#1047"] },
  { text: "Напомнить про отзыв #Белова #hs", title: "Напомнить про отзыв", business: "homestory", refs: ["#Белова"] },
  { text: "Заказать полотенца #polar послезавтра", title: "Заказать полотенца", due: "2026-11-20 18:00", business: "polar" },
  { text: "Сдать отчёт 20 ноября @Глеб", title: "Сдать отчёт", due: "2026-11-20 18:00", assignee: "u-gleb" },
  { text: "Созвон с поставщиком сегодня в 16:00", title: "Созвон с поставщиком", due: "2026-11-18 16:00" },
  { text: "Обновить прайс 25.11 !срочно", title: "Обновить прайс", due: "2026-11-25 18:00", priority: "urgent" },
  { text: "Перезвонить через 2 часа", title: "Перезвонить", due: "2026-11-18 12:00" },
  { text: "Разобрать склад на следующей неделе", title: "Разобрать склад", due: "2026-11-23 18:00" },
  { text: "Посчитать 3 окна завтра утром", title: "Посчитать 3 окна", due: "2026-11-19 09:00" },
  { text: "Подготовить смету к 9 вечера", title: "Подготовить смету", due: "2026-11-18 21:00" },
  { text: "Забрать образцы в понедельник", title: "Забрать образцы", due: "2026-11-23 18:00" },
  { text: "Написать Марине !!!", title: "Написать Марине", priority: "urgent" },
  // LV
  { text: "Piezvanīt klientam rīt 14:00 @Marta", title: "Piezvanīt klientam", due: "2026-11-19 14:00", assignee: "u-marta" },
  { text: "Nosūtīt rēķinu piektdien", title: "Nosūtīt rēķinu", due: "2026-11-20 18:00" },
  { text: "Pārbaudīt ūdeni līdz 12 #polar", title: "Pārbaudīt ūdeni", due: "2026-11-18 12:00", business: "polar" },
  { text: "Pasūtīt dvieļus pēc 3 dienām !augsts", title: "Pasūtīt dvieļus", due: "2026-11-21 18:00", priority: "high" },
  { text: "Martai: sagatavot līgumu parīt", title: "sagatavot līgumu", due: "2026-11-20 18:00", assignee: "u-marta" },
  // EN
  { text: "Call supplier tomorrow at 3pm @John", title: "Call supplier", due: "2026-11-19 15:00", assignee: "u-john" },
  { text: "Send invoice friday !urgent", title: "Send invoice", due: "2026-11-20 18:00", priority: "urgent" },
  { text: "Review contract in 3 days", title: "Review contract", due: "2026-11-21 18:00" },
  { text: "Order fabric Nov 30 #hs", title: "Order fabric", due: "2026-11-30 18:00", business: "homestory" },
  // nothing recognised / not a date
  { text: "Купить 3 рулона ткани", title: "Купить 3 рулона ткани" },
  // crossing midnight: 23:30 Riga — «до 12» and «в 9» mean tomorrow
  { text: "Открыть смену до 12", title: "Открыть смену", due: "2026-11-19 12:00", now: new Date("2026-11-18T21:30:00Z") },
  { text: "Проверить кассу завтра в 9", title: "Проверить кассу", due: "2026-11-20 09:00", now: new Date("2026-11-18T22:30:00Z") },
];

describe("parseQuickAdd — 30 fixture phrases", () => {
  it("has 30 cases", () => expect(CASES.length).toBe(30));
  for (const c of CASES) {
    it(c.text, () => {
      const r = parseQuickAdd(c.text, { users, now: c.now ?? NOW });
      expect(r.title).toBe(c.title);
      expect(riga(r.dueAt)).toBe(c.due);
      expect(r.assigneeId).toBe(c.assignee);
      expect(r.priority).toBe(c.priority);
      expect(r.business).toBe(c.business);
      expect(r.refs.map((x) => x.raw)).toEqual(c.refs ?? []);
    });
  }
});

describe("parseQuickAdd — chips", () => {
  it("returns a chip per recognised piece, in text order", () => {
    const r = parseQuickAdd("Позвонить Беловой завтра 15:00 @Анна !высокий #Белова", { users, now: NOW });
    expect(r.chips.map((c) => c.kind)).toEqual(["due", "assignee", "priority", "ref"]);
    expect(r.chips[0].label).toBe("завтра 15:00");
  });
  it("a skipped chip kind stays in the title", () => {
    const r = parseQuickAdd("Позвонить завтра @Анна", { users, now: NOW }, { skip: ["due"] });
    expect(r.title).toBe("Позвонить завтра");
    expect(r.dueAt).toBeUndefined();
    expect(r.assigneeId).toBe("u-anna");
  });
  it("unknown @name is kept in the title", () => {
    const r = parseQuickAdd("Спросить @Пётр про ткань", { users, now: NOW });
    expect(r.assigneeId).toBeUndefined();
    expect(r.title).toBe("Спросить @Пётр про ткань");
  });
  it("matchUser understands case forms", () => {
    expect(matchUser("Анне", users)?.id).toBe("u-anna");
    expect(matchUser("Игорю", users)?.id).toBe("u-igor");
    expect(matchUser("Глеб", users)?.id).toBe("u-gleb");
    expect(matchUser("Ан", users)).toBeNull();
  });
});
