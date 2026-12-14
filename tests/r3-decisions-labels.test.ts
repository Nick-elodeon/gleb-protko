/**
 * Round 3 (14.12): «Ждут меня» in the glossary words — «Одобрить «…»», «Карусель · LV · IG + FB», tags «Пост» / «Задача», «Ждут вас: N»,
 * human moments instead of ISO, and on «Сегодня» the post card opens the post's «Когда выпустить?» window (no «Правило предложило»).
 */
import { describe, expect, it } from "vitest";
import { humanizeIsoText, humanMoment } from "@/lib/decisions/human-time";
import { postCardLine, postCardTitle, postNetworksText } from "@/lib/approvals/post-label";
import { toCardModel } from "@/lib/decisions/card-model";
import { t } from "@/i18n";
import type { ApprovalView } from "@/lib/approvals/views";

describe("human moments", () => {
  it("«до 2026-12-03T07:05:22.966Z» → «до 3 дек, 09:05» (Riga)", () => {
    const now = new Date("2026-12-14T10:00:00Z");
    expect(humanizeIsoText("Ответить до 2026-12-03T07:05:22.966Z", now, "ru-RU")).toBe("Ответить до 3 дек, 09:05");
    expect(humanizeIsoText("с 2026-12-03T09:05 по 2026-12-04T10:00+02:00", now, "ru-RU")).toBe("с 3 дек, 09:05 по 4 дек, 10:00");
    expect(humanMoment(new Date("2027-01-02T08:00:00Z"), now, "ru-RU")).toBe("2 янв 2027, 10:00");
    expect(humanizeIsoText("Без даты", now)).toBe("Без даты");
  });
});

describe("post card words", () => {
  it("title and line", () => {
    expect(postCardTitle("Новая сессия холода")).toBe("Одобрить «Новая сессия холода»");
    expect(postCardLine({ format: "carousel", language: "lv", networks: ["instagram", "facebook"] })).toBe("Карусель · LV · IG + FB");
    expect(postCardLine({ format: "post", language: "ru", networks: [] })).toBe("Фото · RU");
    expect(postNetworksText(["instagram", "facebook"])).toBe("Instagram + Facebook");
  });
  it("header sheet words", () => {
    // round 7: the sheet's line under «Ждут вас» is the breakdown («13 — 3 поста, …»), not «Ждут вас: 13» again (decisions.quick.t is gone)
    expect(t("decisions.quick.resheniyaZhdutVas", { n: 13 })).toBe("Ждут вас: 13");
    expect(t("decisions.quick.otkrytResheniya")).toBe("Открыть всё, что ждёт вас");
    expect(t("decisions.quick.tagPost")).toBe("Пост");
    expect(t("decisions.quick.tagTask")).toBe("Задача");
  });
  it("«Сегодня»: the post card opens «Когда выпустить?» with the post's channels; no IG-only verb", () => {
    const v = {
      id: "a1", kind: "post.publish", kindLabel: "Пост", group: "content", primary: "", title: "Опубликовать «Зима» в Instagram", summary: "", why: "",
      business: "polar", risk: "low", status: "pending", reversible: false, amountCents: null, checks: [], preview: { manual: false, networks: ["instagram", "facebook"], text: "Зима" },
      payload: { when: "slot" }, editable: [], entity: { type: "post", id: "11111111-1111-1111-1111-111111111111", label: "Пост", href: "/content/posts/11111111-1111-1111-1111-111111111111" },
      requestedBy: null, requestedByName: null, assigneeName: null, createdAt: "2026-12-14T08:00:00.000Z", expiresAt: null, snoozedUntil: null, undoUntil: null, batchKey: null,
      decidedAt: null, decidedByName: null, decidedVia: null, comment: null, rejectReason: null, closedReason: null, executedAt: null, execError: null,
      stale: false, green: true, notGreenReason: null, canDecide: true, mine: false, effect: "publish", source: { kind: "rule", name: null }, exec: null, shadow: false, proposalId: null,
    } as unknown as ApprovalView;
    const m = toCardModel(v, { now: new Date("2026-12-14T10:00:00Z"), caps: { adsWrite: false, messageChannel: false, instagram: { polar: true, homestory: false } } });
    expect(m.yesLabel).toBe("Одобрить и запланировать");
    expect(m.yesHref).toBe("/content/posts/11111111-1111-1111-1111-111111111111?approve=1&returnTo=%2F");
    expect(m.effect).toContain("Instagram + Facebook");
    expect(m.yesLabel).not.toMatch(/Instagram/);
  });
});

describe("decision card: post without «Правило предложило», «Да» is a link to the window", () => {
  it("renders", async () => {
    const { createElement } = await import("react");
    const { renderToStaticMarkup } = await import("react-dom/server");
    const { DecisionCard } = await import("@/components/ui/decision-card");
    const model = { id: "a1", kind: "post.publish", type: "yesno", business: "polar", topic: "Контент", source: { kind: "rule" }, title: "Одобрить «Зима»", effect: "e", undo: "u", risk: "warn", yesLabel: "Одобрить и запланировать", yesHref: "/content/posts/x?approve=1" } as never;
    const html = renderToStaticMarkup(createElement(DecisionCard, { model }));
    expect(html).not.toContain("Правило предложило");
    expect(html).toContain('href="/content/posts/x?approve=1"');
    expect(html).toContain("Одобрить и запланировать");
  });
});

describe("Queue in the glossary words", () => {
  it("«Ждёт одобрения», «Запланировано», «Вышло»; an approved post waiting to be sent is «Запланировано»", async () => {
    const q = await import("@/lib/content/publish/queue-view");
    expect(q.GROUP_ORDER.map((g) => q.GROUP_LABEL[g])).toEqual(["Требует внимания", "Публикуется", "Запланировано", "Ждёт одобрения", "Вышло"]);
    expect(Object.values(q.RECOVERY_TEXT).join(" ")).not.toMatch(/Ждёт решения|Готово к публикации|Опубликовано/);
    const c = q.classify({ status: "approved", scheduledAt: null } as never, [], new Date());
    expect(c!.group).toBe("scheduled");
  });
});

describe("«Когда выпустить?» for a story with a sticker", () => {
  it("says the story comes to Telegram (not «выйдет сам в Instagram»); Facebook keeps its own line; no «API» in the hint", async () => {
    const { channelsNote } = await import("@/components/content/series/when-picker");
    expect(channelsNote(["instagram", "facebook"], { sticker: true })).toBe("Instagram: в это время пришлём сторис в Telegram — добавьте стикер и выложите. Facebook: выйдет сам.");
    expect(channelsNote(["instagram"], { sticker: true })).toBe("Instagram: в это время пришлём сторис в Telegram — добавьте стикер и выложите.");
    expect(channelsNote(["instagram", "facebook"])).toBe("Пост выйдет сам в Instagram и Facebook в это время.");
    expect(t("series.sticker.hint")).not.toMatch(/API/);
    const { readFileSync } = await import("node:fs");
    const picker = readFileSync("src/components/content/series/when-picker.tsx", "utf8");
    expect(picker).not.toMatch(/max-h-64 space-y-1 overflow-y-auto/);
    expect(picker).toMatch(/data-testid="story-sticker-fields"/);
  });
});

describe("«Проверьте перед одобрением» without internal codes", () => {
  it("layer ids become element names; words stay; roles are plain", async () => {
    const { elementName } = await import("@/lib/content/editor/element-name");
    expect(elementName("deco-opt-ticker-t", 3)).toBe("бегущая строка");
    expect(elementName("headline", 1)).toBe("заголовок");
    expect(elementName("plate-h1", 2)).toBe("плашка");
    expect(elementName("x-91-z", 4)).toBe("элемент на слайде 4");
    expect(elementName("Логотип в углу", 1)).toBe("Логотип в углу");
    const { roleLabel } = await import("@/components/content/carousel/labels");
    expect([roleLabel("hook"), roleLabel("use-case"), roleLabel("objection"), roleLabel("cta")]).toEqual(["Первый слайд", "Основной", "Основной", "Призыв"]);
    expect(t("content.cw.zip")).toBe("Скачать слайды");
    const { readFileSync } = await import("node:fs");
    const panel = readFileSync("src/app/(app)/content/posts/[id]/carousel-panel.tsx", "utf8");
    expect(panel).not.toMatch(/data-testid="cw-zip">ZIP</);
    expect(panel).toMatch(/\{!pageTitle && <h2/);
  });
});

describe("one idea «⋯» for the plan window and the calendar", () => {
  it("same items in the same order, «Убрать из плана» last; menus open upwards and focus a neutral item", async () => {
    const { ideaMenuKeys, ideaMenuLabel } = await import("@/lib/content/idea-menu");
    // round 4: the full list in both places; «Открыть в плане» only outside the plan; Threads lives inside «Сделать как…»
    const full = { analysed: true, threads: true, used: false, business: true, canMove: true, canRepeat: true };
    expect(ideaMenuKeys({ ...full, where: "plan" })).toEqual(["move", "repeat", "make", "analyse", "replace", "lab", "drop"]);
    expect(ideaMenuKeys({ ...full, where: "calendar" })).toEqual(["move", "repeat", "make", "analyse", "replace", "lab", "openPlan", "drop"]);
    expect(ideaMenuKeys({ analysed: false, threads: false, used: true, business: true })).toEqual(["analyse", "lab"]);
    expect(ideaMenuKeys({ analysed: false, threads: true, used: true, business: true })).toEqual(["analyse", "threads", "lab"]);
    expect(ideaMenuLabel("drop", { analysed: false })).toBe("Убрать из плана");
    expect(ideaMenuLabel("analyse", { analysed: true })).toBe("Разобрать заново");
    const { readFileSync } = await import("node:fs");
    const board = readFileSync("src/app/(app)/content/plan/idea-dialog.tsx", "utf8");
    const menu = readFileSync("src/components/content/cal/entry-menu.tsx", "utf8");
    expect(board).toMatch(/ideaMenuKeys\(/); expect(menu).toMatch(/ideaMenuKeys\(/);
    expect(board).toMatch(/bottom-\[calc\(100%\+6px\)\]/);
    expect(board).toMatch(/:not\(\[data-danger\]\)/);
    expect(menu).toMatch(/hasAttribute\('data-danger'\)/);
    expect(readFileSync("src/app/api/content/calendar/copy/route.ts", "utf8")).not.toMatch(/deleteIdea\(/);
  });
});

describe("«Новый пост» and the format names", () => {
  it("Reels · Карусель · Фото · Сторис everywhere; the screen is titled «Новый пост»; «←» goes back where the person came from", async () => {
    const { FORMAT_LABEL } = await import("@/lib/content/d/pure");
    expect([FORMAT_LABEL.reel, FORMAT_LABEL.carousel, FORMAT_LABEL.post, FORMAT_LABEL.story]).toEqual(["Reels", "Карусель", "Фото", "Сторис"]);
    const { calText } = await import("@/lib/content/cal/text");
    expect(calText("ru", "cal.format.video" as never)).toBe("Reels");
    const { MAKE_AS } = await import("@/lib/content/cal/links");
    expect(MAKE_AS.slice(0, 4)).toEqual(["reel", "carousel", "post", "story"]);
    expect(t("content.realise.format.post")).toBe("Фото");
    expect(t("content.realise.pageTitle")).toBe("Новый пост");
    const { withReturnTo, safeReturnTo } = await import("@/lib/ui/return-to");
    expect(withReturnTo("/content/plan/realise/i-1?format=reel", "/content/calendar?view=week&date=2026-12-14")).toBe("/content/plan/realise/i-1?format=reel&returnTo=%2Fcontent%2Fcalendar%3Fview%3Dweek%26date%3D2026-12-14");
    expect(safeReturnTo("/content/calendar?view=week")).toBe("/content/calendar?view=week");
    const { readFileSync } = await import("node:fs");
    expect(readFileSync("src/app/(app)/content/plan/realise/[id]/page.tsx", "utf8")).toMatch(/safeReturnTo\(sp\.returnTo \?\? sp\.from\)/);
  });
});

describe("editor text toolbar", () => {
  it("is a row of its own above the slide, never floating over the hint", async () => {
    const { readFileSync } = await import("node:fs");
    const panel = readFileSync("src/app/(app)/content/posts/[id]/carousel-panel.tsx", "utf8");
    const bar = panel.slice(panel.indexOf('data-testid="le-floating"') - 400, panel.indexOf('data-testid="le-floating"'));
    expect(bar).not.toMatch(/absolute|-translate-y-full/);
    expect(panel.indexOf('data-testid="le-floating"')).toBeLessThan(panel.indexOf("<div ref={stageRef}"));
  });
});
