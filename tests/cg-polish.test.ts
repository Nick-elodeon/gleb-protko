/**
 * Lead's walk of the live Content tab as Gleb (09.12) — the pure parts of the fixes:
 *  1. «Новый ролик»: a main video is ALWAYS preselected (the one that talks, else the longest); the primary button follows the mode;
 *  3. Trends «Общие»: Wikipedia-only tops (Puzuris, Ogres novads…) only when they match the brand's niche;
 *  5. one human post title for the post page, Queue, calendar, Library (no «Тема: … Крючок (…): …»);
 *  6. a project from pool videos belongs to the business of its videos.
 */
import { describe, expect, it } from "vitest";
import { keepMain, pickMain, primaryAction, type NewItem } from "@/lib/video-editor/new-video";
import { briefTitle, namedPostTitle } from "@/lib/content/post-title";
import { relevantGeneral } from "@/lib/content/d/trend-views";
import { projectBusiness } from "@/lib/video-editor/from-materials";
import { postTitle } from "@/lib/content/publish/queue-view";

const mat = (key: string, duration: number | null, speechWords?: number): NewItem => ({ key, kind: "material", materialId: key, assetId: key, name: key, bytes: 1, duration, business: "polar", ...(speechWords !== undefined ? { speechWords } : {}) });

describe("1. «Новый ролик»: the main video", () => {
  it("6 videos from a link, nothing picked: one is main — the one with recognised speech, not the longest", () => {
    const items = [mat("a", 40), mat("b", 120), mat("c", 30, 85), mat("d", 15), mat("e", 60), mat("f", 22)];
    expect(pickMain(items)).toBe("c");
    expect(keepMain(items, null)).toBe("c");
  });
  it("no speech known → the longest; a couple of stray words are not speech", () => {
    expect(pickMain([mat("a", 40), mat("b", 120, 2), mat("c", 30)])).toBe("b");
    expect(pickMain([mat("a", 40, 3), mat("b", 120)])).toBe("b");
  });
  it("the most speech wins; equal speech → the longer one", () => {
    expect(pickMain([mat("a", 40, 20), mat("b", 120, 90)])).toBe("b");
    expect(pickMain([mat("a", 40, 20), mat("b", 120, 20)])).toBe("b");
  });
  it("a main that left the list is replaced; a list with videos never has no main", () => {
    const items = [mat("a", 10), mat("b", 20)];
    expect(keepMain(items, "gone")).toBe("b");
    expect(keepMain(items, "a")).toBe("a");
    expect(keepMain([], null)).toBeNull();
  });
  it("the primary button: the link's mode wins; without it b-roll → «Смонтировать», one video → «Только титры»", () => {
    expect(primaryAction("montage", 0)).toBe("montage");
    expect(primaryAction("captions", 5)).toBe("captions");
    expect(primaryAction(undefined, 5)).toBe("montage");
    expect(primaryAction(undefined, 0)).toBe("captions");
  });
});

describe("3. Trends «Общие»: only what can concern the brand", () => {
  const card = (kind: string, title: string, angle: string | null = null) => ({ kind, title, angle });
  const cards = [card("wikipedia", "Puzuris"), card("wikipedia", "Ogres novads"), card("wikipedia", "Jupiters (planēta)"), card("wikipedia", "Pirts"), card("google_trends", "Eirovīzija 2027", "Latvija izvēlas dziesmu")];
  it("Wikipedia-only items without a niche word are hidden; Google Trends stay", () => {
    expect(relevantGeneral(cards, ["pirts", "sauna", "aukstā vanna"]).map((c) => c.title)).toEqual(["Pirts", "Eirovīzija 2027"]);
  });
  it("no niche words → no Wikipedia tops at all", () => {
    expect(relevantGeneral(cards, []).map((c) => c.kind)).toEqual(["google_trends"]);
  });
});

describe("5. one human post title", () => {
  const raw = "Тема: Ледяная купель зимой. Крючок (первая строка / первые 1,5 секунды): Ты думаешь, это больно?";
  it("strips «Тема:» and the hook label", () => {
    expect(briefTitle(raw)).toBe("Ледяная купель зимой");
    expect(briefTitle("Тема: Сауна после работы.\nКрючок (первая строка / первые 1,5 секунды): Устал?")).toBe("Сауна после работы");
    expect(briefTitle("Крючок (первая строка / первые 1,5 секунды): Устал?")).toBe("Устал?");
    expect(briefTitle("Tēma: Romiešu žalūzijas. Bez cenām.")).toBe("Romiešu žalūzijas");
    expect(briefTitle("Сделай карусель на тему «Шторы в детскую». Угол подачи: …")).toBe("Шторы в детскую");
    expect(briefTitle("Просто запрос без префикса")).toBe("Просто запрос без префикса");
    expect(briefTitle("")).toBe("");
  });
  it("idea title → brief topic → caption; the Queue uses the same", () => {
    expect(namedPostTitle({ ideaTitle: "Купель", brief: raw, caption: "Подпись" })).toBe("Купель");
    expect(namedPostTitle({ brief: raw, caption: "Подпись" })).toBe("Ледяная купель зимой");
    expect(namedPostTitle({ brief: "", caption: "Подпись\nвторая" })).toBe("Подпись");
    expect(postTitle({ id: "12345678", brief: raw, caption: "" })).toBe("Ледяная купель зимой");
    expect(postTitle({ id: "12345678", brief: raw, caption: "", ideaTitle: "Купель" })).toBe("Купель");
    expect(postTitle({ id: "12345678", brief: "", caption: "" })).toBe("Пост 123456");
  });
});

describe("6. the business of a project from pool videos", () => {
  it("the videos' business wins over the requested one; «Общее» takes the requested; two businesses never mix", () => {
    expect(projectBusiness(["homestory", null], "polar")).toBe("homestory");
    expect(projectBusiness([null, null], "polar")).toBe("polar");
    expect(projectBusiness(["polar", "homestory"], "polar")).toBe("mixed");
  });
});
