/**
 * Content path, end to end (07.12): the guards found by the live check.
 *  - language: no Russian word in a Latvian / English text (post writer, Threads, carousel check, no-AI draft)
 *  - story: no caption (the writer's note for the owner used to be the post's name on cards)
 *  - topic fit: a photo is taken for a slide only when it fits the topic, in any language
 *  - Reels that is only the source footage is «Нужен монтаж», not «Готов», and cannot be approved
 *  - auto-picked photos are «без людей» whatever chose them (the engine's own choice included)
 */
import { describe, it, expect } from "vitest";
import { cyrillicWords, languageLeak, postTexts } from "@/lib/content/language-guard";
import { threadsRuleProblems } from "@/lib/content/threads-rules";
import { validateGenerated, fallbackGenerated } from "@/lib/ai/legacy";
import { topicScore, topicConcepts } from "@/lib/pool/topic-match";
import { isMachineReel, reelNeedsMontage } from "@/lib/content/reel-state";
import { postName } from "@/lib/approvals/describe";
import { pictureNote } from "@/lib/content/carousel/build";
import { captionFor } from "@/lib/content/publish/limits";

describe("language guard", () => {
  it("finds a Russian word inside a Latvian text, not in a Russian one", () => {
    expect(cyrillicWords("lv", ["Aizkaru tīrīšana mājās, rezervē vietu — Заметка"])).toEqual(["Заметка"]);
    expect(cyrillicWords("en", ["Book a session", "#шторы"])).toEqual(["#шторы".slice(1)]);
    expect(cyrillicWords("ru", ["Записаться в Piņķi"])).toEqual([]);
    expect(cyrillicWords("lv", ["Piņķi, Rīga, Euroled.lv — 24/7"])).toEqual([]);
  });
  it("explains the leak in Russian and collects every text field of a post", () => {
    expect(languageLeak("lv", ["Labdien!", "слово"])).toMatch(/латышском.*«слово»/);
    expect(languageLeak("lv", ["Labdien!"])).toBeNull();
    expect(postTexts({ caption: "a", hashtags: ["#b"], coverTitle: "c", frames: [{ fields: { title: "d", cta: "e" } }] })).toEqual(["a", "#b", "c", "d", "e"]);
  });
  it("Threads: a Latvian post with a Russian word is a rule problem; the Russian one is not", () => {
    expect(threadsRuleProblems({ text: "Kā jūtaties pēc ledus? Расскажите", kind: "question", language: "lv" })).toContain("LANG_LEAK");
    expect(threadsRuleProblems({ text: "Kā jūtaties pēc ledus?", kind: "question", language: "lv" })).not.toContain("LANG_LEAK");
    expect(threadsRuleProblems({ text: "Как вы себя чувствуете?", kind: "question", language: "ru" })).not.toContain("LANG_LEAK");
  });
  it("the no-AI draft never turns the Russian brief into visible Latvian text", () => {
    const g = fallbackGenerated("post", [], "Идея: чистка штор. Показать до и после", "Pieraksties", "HomeStory Riga", "lv");
    expect(cyrillicWords("lv", postTexts(g))).toEqual([]);
    expect(g.caption).toBe("");
    const ru = fallbackGenerated("post", [], "Идея: чистка штор. Показать до и после", "Записаться", "HomeStory Riga", "ru");
    expect(ru.caption).toMatch(/чистка штор/);
  });
});

describe("story has no caption", () => {
  const g = { pillar: "experience" as const, frames: [{ template: "story_question", assetIndex: null, fields: { question: "Kā jums šodien?", hint: "" } }], caption: "Piezīme: Заметка для сторис — добавить опрос", hashtags: ["#a"] };
  it("validateGenerated clears the writer's note and the hashtags of a story, keeps them for a post", () => {
    const s = validateGenerated(g, "story", []);
    expect(s.caption).toBe("");
    expect(s.hashtags).toEqual([]);
    const p = validateGenerated({ ...g, frames: [{ template: "post_quote", assetIndex: null, fields: { quote: "Labdien" } }] }, "post", []);
    expect(p.caption).toMatch(/Piezīme/);
  });
  it("an old story whose caption holds a note is not named by it on cards, and nothing publishes it", () => {
    expect(postName({ caption: "Piezīme: Заметка для сторис", brief: "Sezonas piedāvājums", format: "story" })).toBe("Sezonas piedāvājums");
    expect(postName({ caption: "Piezīme: x", brief: "b", format: "post" })).toBe("Piezīme: x");
    expect(captionFor("instagram", "Piezīme: Заметка для сторис", ["#a"], "story")).toBe("");
    expect(captionFor("facebook", "Piezīme: Заметка для сторис", ["#a"], "story")).toBe("");
  });
});

describe("topic fit across languages", () => {
  it("curtain cleaning in Latvian matches a Russian description of curtains, not an awning", () => {
    const topic = "Aizkaru tīrīšana mājās: kā mazgāt tīklus";
    expect(topicConcepts(topic)).toEqual(new Set(["curtain", "cleaning"]));
    expect(topicScore(topic, "чистка штор: лёгкий тюль на окне")).toBeGreaterThanOrEqual(6);
    expect(topicScore(topic, "маркиза над террасой кафе")).toBe(0);
    expect(topicScore("Ледяная купель утром", "Пар над купелью на рассвете")).toBeGreaterThan(0);
    expect(topicScore("anything", null)).toBe(0);
  });
});

describe("Reels that is only the source footage", () => {
  it("a machine-made Reels (plan idea) with raw footage needs montage; an uploaded one does not", () => {
    expect(isMachineReel({ format: "reel", ideaId: "i1", origin: "plan" })).toBe(true);
    expect(isMachineReel({ format: "reel", ideaId: null, origin: "manual" })).toBe(false);
    expect(isMachineReel({ format: "post", ideaId: "i1", origin: "plan" })).toBe(false);
    expect(reelNeedsMontage({ format: "reel", videoOptions: { removeSilence: true, maxDurationSec: 90, captions: false, endCard: false, needsMontage: true } })).toBe(true);
    expect(reelNeedsMontage({ format: "reel", videoOptions: { removeSilence: true, maxDurationSec: 90, captions: false, endCard: false } })).toBe(false);
  });
});

describe("what the slide says when the AI picture could not be made", () => {
  it("names the provider's reason and what the slide got instead", () => {
    const money = pictureNote("На счёте Gemini закончились деньги — пополните баланс Google AI Studio, затем повторите.", false);
    expect(money).toMatch(/закончились деньги/);
    expect(money).toMatch(/типографикой/);
    expect(pictureNote("Лимит картинок ИИ (на пост или на день) исчерпан — возьмите своё фото или типографику.", true)).toMatch(/Лимит картинок ИИ \(на пост или на день\) исчерпан\. Взято фото из ваших материалов/);
    expect(pictureNote(undefined, false)).toMatch(/картинка не нарисована/);
  });
});

describe("F1: topic fit probes (review pairs)", () => {
  it("curtain ↔ fabric is linked; brand and price words do not invent matches; video montage is not curtain installation", () => {
    expect(topicScore("Kā izvēlēties aizkarus", "ткань блэкаут")).toBeGreaterThanOrEqual(3);
    expect(topicScore("Video montāža ar mūziku", "замер окна и монтаж карниза")).toBe(0);
    expect(topicScore("Aizkaru montāža mājās", "монтаж карниза")).toBeGreaterThanOrEqual(3);
    expect(topicScore("Price of membership", "ice bath")).toBe(0);
    expect(topicScore("Ice bath basics", "ice bath")).toBeGreaterThanOrEqual(3);
    expect(topicScore("HomeStory piedāvājums martā", "интерьер гостиной")).toBe(0);
  });
});

describe("F2: no photo at all", () => {
  const g = (template: string, fields: Record<string, string>) => ({ pillar: "experience" as const, frames: [{ template, assetIndex: null, fields }], caption: "c", hashtags: [] });
  it("a post and a story with a photo template and zero photos become typography, not an error", () => {
    const p = validateGenerated(g("post_photo_title", { title: "Aizkaru tīrīšana" }), "post", []);
    expect(p.frames[0]).toMatchObject({ template: "post_quote", fields: { quote: "Aizkaru tīrīšana" } });
    const s = validateGenerated(g("story_photo_title", { title: "Kā jums šodien?", cta: "Pieraksties" }), "story", []);
    expect(s.frames[0]).toMatchObject({ template: "story_question", fields: { question: "Kā jums šodien?", hint: "Pieraksties" } });
  });
});
