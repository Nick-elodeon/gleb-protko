/** П3 волна 2: запросы П7 и П8 к карточке: ссылка «Сделайте сами», «Другой формат», «Было / Стало» (чистая модель). */
import { describe, it, expect } from "vitest";
import { toCardModel } from "@/lib/decisions/card-model";
import type { ApprovalView } from "@/lib/approvals/views";

const NOW = new Date("2026-11-20T08:00:00Z");
const caps = { adsWrite: false, messageChannel: false, instagram: { polar: true, homestory: true } };
const view = (over: Partial<ApprovalView>): ApprovalView => ({
  id: "a1", kind: "ads.pause", kindLabel: "Реклама", group: "Реклама", primary: "Утвердить", title: "Поставьте на паузу «Lunch offer»: 28 € за 3 дн., 0 заявок", summary: "", why: "Нет заявок за 3 дня.",
  business: "homestory", risk: "low", status: "pending", reversible: true, amountCents: 2800, checks: [], preview: {}, payload: {}, editable: [], entity: null,
  requestedBy: null, requestedByName: null, assigneeName: null, createdAt: "2026-11-20T07:00:00Z", expiresAt: null, snoozedUntil: null, undoUntil: null, batchKey: null,
  decidedAt: null, decidedByName: null, decidedVia: null, comment: null, rejectReason: null, closedReason: null, executedAt: null, execError: null,
  stale: false, green: false, notGreenReason: null, canDecide: true, mine: false, effect: "ads", source: { kind: "rule", name: null }, exec: null, shadow: false, proposalId: null, ...over,
});

describe("ads «Сделайте сами»: ссылка на конкретный объект", () => {
  it("manualHref от П7 ведёт на кампанию, а не на общий Ads Manager", () => {
    const href = "https://adsmanager.facebook.com/adsmanager/manage/campaigns?act=1&selected_campaign_ids=77";
    const m = toCardModel(view({ preview: { name: "Lunch offer", manualHref: href } }), { now: NOW, caps });
    expect(m.type).toBe("manual");
    expect(m.manualPrimary).toEqual({ label: "Открыть Ads Manager", href });
  });
  it("Google: подпись и ссылка Google Ads; чужая ссылка не из https не принимается", () => {
    const g = toCardModel(view({ payload: { name: "Search brand" }, preview: { manualHref: "https://ads.google.com/aw/campaigns?campaignId=5" } }), { now: NOW, caps });
    expect(g.manualPrimary).toEqual({ label: "Открыть Google Ads", href: "https://ads.google.com/aw/campaigns?campaignId=5" });
    const bad = toCardModel(view({ preview: { manualHref: "javascript:alert(1)" } }), { now: NOW, caps });
    expect(bad.manualPrimary?.href).toBe("https://adsmanager.facebook.com/");
  });
  it("без ссылки — запасная общая", () => {
    expect(toCardModel(view({}), { now: NOW, caps }).manualPrimary?.href).toBe("https://adsmanager.facebook.com/");
  });
});

describe("lab.decision: подпись «Да» по решению", () => {
  it("kill → «Убрать …»", () => {
    const m = toCardModel(view({ kind: "lab.decision", effect: "internal", payload: { name: "карусель с ценой", decision: "kill" }, amountCents: null }), { now: NOW, caps });
    expect(m.yesLabel).toBe("Убрать «карусель с ценой»");
  });
});

describe("пост из фото: «Другой формат»", () => {
  const post = (over: Partial<ApprovalView> = {}) => view({ kind: "post.publish", effect: "publish", amountCents: null, preview: { text: "Подпись", origin: "photo", manual: false, name: "Кухня" }, proposalId: "p-77", ...over });
  it("есть ссылка на студию с предложением", () => {
    const m = toCardModel(post(), { now: NOW, caps });
    expect(m).toMatchObject({ altLabel: "Другой формат", altHref: "/content/studio?proposal=p-77" });
  });
  it("не из фото, без предложения и «Опубликуйте сами» — кнопки нет", () => {
    expect(toCardModel(post({ preview: { text: "x", origin: null } }), { now: NOW, caps }).altHref).toBeUndefined();
    expect(toCardModel(post({ proposalId: null }), { now: NOW, caps }).altHref).toBeUndefined();
    expect(toCardModel(post({ preview: { text: "x", origin: "photo", manual: true } }), { now: NOW, caps }).altHref).toBeUndefined();
  });
});

describe("версия 2 и правило в модели", () => {
  it("revision берётся только из правильной формы, длинное обрезается; ruleOffer приходит из контекста", () => {
    const rev = { n: 2, was: { title: "Старый", text: "а".repeat(900) }, now: { title: "Новый", text: "Короче" }, comment: "короче", changes: "убрали повтор" };
    const m = toCardModel(view({ preview: { revision: rev } }), { now: NOW, caps, ruleOffer: { lessonId: "l1", text: "Не называть цены" } });
    expect(m.revision).toMatchObject({ n: 2, was: { title: "Старый" }, now: { text: "Короче" }, comment: "короче" });
    expect(m.revision!.was.text!.length).toBeLessThanOrEqual(400);
    expect(m.ruleOffer).toEqual({ lessonId: "l1", text: "Не называть цены" });
    expect(toCardModel(view({ preview: { revision: { n: "2" } } }), { now: NOW, caps }).revision).toBeUndefined();
  });
});
