/** Карточка заявки в диалоге и блок «Распределение» (16.12): рисуются, кнопки на месте, в LV без русских слов. */
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {}, refresh: () => {}, replace: () => {} }), usePathname: () => "/inbox", useSearchParams: () => new URLSearchParams() }));

import { withLocale } from "@/i18n/server";
import { LeadCard, HandOver, EstimateFromChat } from "@/components/inbox/lead-card";
import { RoutingSettingsForm } from "@/components/settings/routing-settings";
import { DEFAULT_HOURS } from "@/lib/crm/routing";
import type { LeadCardView, Person } from "@/lib/crm/lead-view";

const people: Person[] = [{ id: "u1", name: "Анна Б.", onShift: true, shiftEnd: "18:00", openDeals: 3 }, { id: "u2", name: "Илзе К.", onShift: false, shiftEnd: null, openDeals: 1 }];
const lead = (o: Partial<LeadCardView> = {}): LeadCardView => ({
  dealId: "d1", status: "pending", business: "homestory", serviceKey: "order", serviceName: "Заказ", productKinds: ["roman", "curtains"], notLeadReason: null,
  healthFlag: false, confidence: 0.9, suggestedBy: "ai", owner: { id: "u1", name: "Анна Б." }, ownerReason: "на смене до 18:00 · открытых заявок: 3", dealTitle: "Илзе: Заказ", ...o,
});
const svcs = [{ key: "order", name: "Заказ" }, { key: "cleaning", name: "Химчистка" }];
const CYR = /[А-Яа-яЁё]/;

describe("карточка заявки", () => {
  it("ru: «Похоже на заявку», чипы изделий, ответственный, «Принять / Изменить / Не заявка»", () => {
    const html = withLocale("ru", () => renderToStaticMarkup(<LeadCard conversationId="c1" lead={lead()} services={svcs} people={people} />));
    for (const s of ["ИИ · разбор переписки", "Похоже на заявку", "HomeStory · Заказ", "римские", "шторы/тюль", "Анна Б.", "на смене до 18:00", "Принять", "Изменить", "Не заявка"]) expect(html).toContain(s);
  });
  it("Polar со здоровьем: только пометка «проверить противопоказания»; сомнение — «Не заявка?»", () => {
    const html = withLocale("ru", () => renderToStaticMarkup(<LeadCard conversationId="c1" lead={lead({ business: "polar", serviceName: "Запись", productKinds: [], healthFlag: true, notLeadReason: null })} services={svcs} people={people} />));
    expect(html).toContain("упоминает здоровье — проверить противопоказания");
    const doubt = withLocale("ru", () => renderToStaticMarkup(<LeadCard conversationId="c1" lead={lead({ notLeadReason: "похоже на поставщика" })} services={svcs} people={people} />));
    expect(doubt).toContain("Не заявка? похоже на поставщика");
  });
  it("lv: кнопки и подписи без кириллицы (кроме имён)", () => {
    const html = withLocale("lv", () => renderToStaticMarkup(<>
      <LeadCard conversationId="c1" lead={lead({ owner: { id: "u1", name: "Anna" }, ownerReason: "", serviceName: "Pasūtījums" })} services={[{ key: "order", name: "Pasūtījums" }]} people={[]} />
      <HandOver conversationId="c1" people={[]} currentId={null} /><EstimateFromChat conversationId="c1" />
    </>));
    expect(html).toContain("Pieņemt");
    expect(html).toContain("Nodot citam");
    expect(html.replace(/<[^>]+>/g, " ")).not.toMatch(CYR);
  });
});

describe("Распределение", () => {
  const init = (["homestory", "polar"] as const).map((business) => ({ business, hours: DEFAULT_HOURS[business], reminderMin: 15, escalationMin: 30, autoReplyOn: true, autoReply: { ru: "ответим утром", lv: "atbildēsim no rīta" }, autoLead: true, skipOffShift: true, autoAccept: false }));
  it("ru: пять шагов, часы по дням, автоответ, минуты, переключатели", () => {
    const html = withLocale("ru", () => renderToStaticMarkup(<RoutingSettingsForm initial={init} noOwner={2} />));
    for (const s of ["Пришло сообщение", "Сразу заявка «Новая»", "Рабочие часы", "Автоответ ночью и в выходной", "Первый ответ: напомнить через", "Не назначать тех, кто не на смене", "Принимать автоматически", "Без ответственного: 2", "Открыть очередь"]) expect(html).toContain(s);
    expect(html).toContain('value="09:00"');
    expect(html).toContain('value="22:00"');
  });
});
