/**
 * Round 4 (14.12): one count of ideas (calendar = «Идеи недели» = «Список идей» = the plan banner), and the glossary format words
 * «Reels · Карусель · Фото · Сторис» everywhere (Посты filters, card rows, «Сегодня»). Pure.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { isPlanIdea, runIdeaCounts } from "@/lib/content/plan-ideas";
import { listable, pillarName, audienceOf } from "@/lib/content/plan-list";
import { normalizeFormatRows, postFormatIdOf } from "@/lib/approvals/format-row";
import { t } from "@/i18n";
import type { IdeaView } from "@/lib/content/d/ideas";

// 8 Instagram/Facebook ideas + 5 Threads texts of the plan run «r1»; a dropped one; a «Лента Threads» feed draft (not a plan idea)
const raw = [
  ...Array.from({ length: 8 }, (_, i) => ({ id: `ig${i}`, source: "plan", status: "planned", details: {}, planRunId: "r1", business: "homestory" })),
  ...Array.from({ length: 5 }, (_, i) => ({ id: `th${i}`, source: "threads", status: "new", details: { threads: { origin: "plan" } }, planRunId: "r1", business: "homestory" })),
  { id: "gone", source: "plan", status: "dropped", details: {}, planRunId: "r1", business: "homestory" },
  { id: "feed", source: "threads", status: "new", details: { threads: { origin: "week" } }, planRunId: null, business: "homestory" },
];
// what the page gets: listIdeas leaves the feed draft out (notThreadsFeedRow), the view marks Threads texts
const views = raw.filter((r) => !(r.source === "threads" && (r.details as { threads?: { origin?: string } }).threads?.origin !== "plan"))
  .map((r) => ({ id: r.id, status: r.status, business: r.business, planRunId: r.planRunId, threads: r.source === "threads" ? { kind: "q", text: "", topicTag: "", weekStart: "2026-12-14" } : null }) as unknown as IdeaView);

describe("one count of ideas", () => {
  it("calendar (isPlanIdea) = list (listable) = banner (runIdeaCounts) = 13", () => {
    const calendar = raw.filter(isPlanIdea).length;
    const list = listable(views).length;
    const banner = runIdeaCounts(views, "r1", "homestory");
    expect(calendar).toBe(13);
    expect(list).toBe(calendar);
    expect(banner).toEqual({ total: 13, feed: 8, threads: 5 });
    // round 8: the counts of the proposals block header
    expect(t("content.proposals.countSplit", { n: banner.total, feed: banner.feed, threads: banner.threads }))
      .toBe("13 предложений — 8 для Instagram/Facebook и 5 для Threads");
  });
  it("«Лента Threads»: the header and «Постов: N» speak of the same posts", () => {
    expect(t("content.wp4.threads.weekLine", { slots: 11, n: 7 })).toBe("По ритму недели — 11 постов, сейчас готово 7. Ничего не уходит в Threads без вашего решения.");
    const view = readFileSync("src/app/(app)/content/threads/threads-view.tsx", "utf8");
    expect(view).not.toMatch(/11 коротких постов/u);
    expect(view).not.toMatch(/sticky z-fab/u); // no floating bar over the first card
  });
  it("rubrics and «Для кого» in plain words", () => {
    expect(["community", "results", "experience", "education", "offer"].map(pillarName)).toEqual(["Сообщество", "Результаты", "Опыт клиентов", "Польза", "Предложение"]);
    expect(["unaware", "problem", "solution", "product", "most"].map(audienceOf)).toEqual(["new", "new", "compare", "compare", "ready"]);
    expect(t("content.audience.line", { who: t("content.audience.ready") })).toBe("Для кого: готовы купить");
  });
});

describe("format words of the glossary", () => {
  it("«Посты» filters: Reels · Карусели · Фото · Сторис; a photo card says «Фото»", () => {
    expect([t("content.libraryView.tabVideo"), t("content.libraryView.tabKarusel"), t("content.wp4.lib.tabPost"), t("content.wp4.lib.tabStory")]).toEqual(["Reels", "Карусели", "Фото", "Сторис"]);
    expect(t("content.libraryView.fmtPost")).toBe("Фото");
    const lib = readFileSync("src/app/(app)/content/library/library-view.tsx", "utf8");
    expect(lib.indexOf('["reel", t("content.libraryView.tabVideo")]')).toBeLessThan(lib.indexOf('["carousel", t("content.libraryView.tabKarusel")]'));
  });
  it("a card's «Формат» row is the glossary word, old cards too", () => {
    expect(normalizeFormatRows([["Формат", "пост"], ["Язык", "RU"]])).toEqual([["Формат", "Фото"], ["Язык", "RU"]]);
    expect(normalizeFormatRows([["Формат", "carousel"]])).toEqual([["Формат", "Карусель"]]);
    expect(postFormatIdOf("Карусель")).toBe("carousel");
    expect(postFormatIdOf("Reels")).toBe("reel");
  });
  it("the slide format on «Сегодня» and in the editor: «Карусель · 4:5»", () => {
    expect(t("content.cfmt.feed")).toBe("Карусель · 4:5");
    expect(t("content.cfmt.stories")).toBe("Сторис · 9:16");
    expect(readFileSync("src/components/today/content-home.tsx", "utf8")).not.toMatch(/formatSize\(f\)/u);
  });
});
