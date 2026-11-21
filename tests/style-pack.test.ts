/** Brand style pack: defaults, merge of the owner's overrides, styled slide layouts, montage style and the AI-montage EDL (pure). */
import { describe, it, expect } from "vitest";
import {
  STYLE_PACK_DEFAULTS, POLAR_STYLE, HOMESTORY_STYLE, cleanMaskTokens, StylePackSchema, resolveStylePack, stylePackOverrides, deepMerge, slideStyleOf, packPaletteList, voiceForPrompt,
} from "@/lib/content/style-pack";
import { buildStyledSlideLayout, slideKindOf, listItems, fontWidthFactor, SLIDE_KINDS } from "@/lib/content-core/carousel-styled-layout";
import { layoutToSvg } from "@/lib/content-core/carousel-layout";
import { lintSlideLayouts } from "@/lib/content-core";
import { BUNDLED_FONTS } from "@/lib/content/editor/fonts-catalog";
import { montageStyleFromPack, frameFromPack, styleFamilies } from "@/lib/video-editor/brand-style";
import { EdlSchema, applyEdl, checkEdl, cutsOf, ruleBasedEdl } from "@/lib/video-editor/edl";
import { MontageDocSchema, parseDoc, type MontageDoc } from "@/lib/video-editor/doc";
import { storyPlacement } from "@/lib/content/carousel/render";
import { syncCopyFromLayouts, patchCopyIntoLayout } from "@/lib/content/editor/custom-layout";

describe("style pack defaults", () => {
  it("both packs are valid and use bundled fonts", () => {
    for (const p of Object.values(STYLE_PACK_DEFAULTS)) {
      expect(StylePackSchema.safeParse(p).success).toBe(true);
      expect(BUNDLED_FONTS.some((f) => f.family === p.fonts.heading)).toBe(true);
      expect(p.carousel.margin.side).toBeGreaterThanOrEqual(72);
      expect(p.voice.slides.min).toBeLessThanOrEqual(p.voice.slides.max);
    }
  });
  it("palette list starts with the surface", () => {
    expect(packPaletteList(POLAR_STYLE)[0]).toBe(POLAR_STYLE.palette.surface.toUpperCase());
  });
});

describe("merge of overrides", () => {
  it("empty or missing stored value → the code default", () => {
    expect(resolveStylePack("polar", undefined)).toBe(POLAR_STYLE);
    expect(resolveStylePack("homestory", {})).toEqual(HOMESTORY_STYLE);
  });
  it("deep override changes one key and keeps the rest", () => {
    const p = resolveStylePack("polar", { carousel: { caps: false, footer: { counter: false } }, palette: { accent: "#FF0000" } });
    expect(p.carousel.caps).toBe(false);
    expect(p.carousel.footer.counter).toBe(false);
    expect(p.carousel.footer.handle).toBe(POLAR_STYLE.carousel.footer.handle);
    expect(p.palette.accent).toBe("#FF0000");
    expect(p.palette.surface).toBe(POLAR_STYLE.palette.surface);
  });
  it("an invalid section is dropped, valid sections stay", () => {
    const p = resolveStylePack("polar", { palette: { accent: "red" }, fonts: { heading: "Comic Sans" }, carousel: { align: "center" } });
    expect(p.palette.accent).toBe(POLAR_STYLE.palette.accent);
    expect(p.fonts.heading).toBe(POLAR_STYLE.fonts.heading);
    expect(p.carousel.align).toBe("center");
  });
  it("unknown keys are ignored; arrays replace; null box clears the subtitle box", () => {
    const p = resolveStylePack("homestory", { foo: 1, voice: { arc: ["a1", "a2"] }, video: { subtitles: { box: null } } });
    expect(p.voice.arc).toEqual(["a1", "a2"]);
    expect(p.video.subtitles.box).toBeNull();
    expect((p as unknown as Record<string, unknown>).foo).toBeUndefined();
    expect(deepMerge({ a: { b: 1, c: 2 } }, { a: { b: undefined } })).toEqual({ a: { b: 1, c: 2 } });
  });
  it("overrides diff stores only what differs", () => {
    const p = resolveStylePack("polar", { carousel: { decor: "frame" } });
    expect(stylePackOverrides("polar", p)).toEqual({ carousel: { decor: "frame" } });
    expect(stylePackOverrides("polar", POLAR_STYLE)).toEqual({});
  });
  it("owner palette away from the pack wins in the slide style", () => {
    expect(slideStyleOf(POLAR_STYLE, packPaletteList(POLAR_STYLE)).palette.surface).toBe(POLAR_STYLE.palette.surface);
    const own = slideStyleOf(POLAR_STYLE, ["#222222", "#F2C94C"]);
    expect(own.palette.surface).toBe("#222222");
    expect(own.palette.accent).toBe("#F2C94C");
  });
  it("voice brief for the composer carries the cover formula and slide count", () => {
    const v = voiceForPrompt(HOMESTORY_STYLE);
    expect(v.coverFormula).toBe(HOMESTORY_STYLE.voice.coverFormula);
    expect(v.slideCount).toEqual(HOMESTORY_STYLE.voice.slides);
  });
});

describe("styled slide layout", () => {
  const base = { strategy: "typographic" as const, brandName: "Brand", total: 5, hasBackgroundImage: false, handle: "@brand", address: "Iela 1, Rīga", site: "brand.lv" };
  const copy = {
    cover: { role: "hook", headline: "Три минуты тишины при плюс четырёх", body: "" },
    content: { role: "benefit", headline: "Сначала дыхание, потом вода", body: "Тренер ведёт первые секунды: длинный выдох, плечи вниз. Холод становится ощущением." },
    list: { role: "benefit", headline: "Что взять с собой", body: "Полотенце и шлёпанцы\n- Купальник\n3. Воду" },
    quote: { role: "objection", headline: "«Комната стала выше и тише»", body: "Анна, Межапаркс" },
    cta: { role: "cta", headline: "Подберём ткань у вас дома", body: "Привезём образцы.", cta: "Записаться" },
  };
  for (const pack of [POLAR_STYLE, HOMESTORY_STYLE]) for (const kind of SLIDE_KINDS) {
    it(`${pack.label.split(" ")[0]} ${kind}: renders, keeps ids, no lint errors`, () => {
      const idx = SLIDE_KINDS.indexOf(kind);
      const l = buildStyledSlideLayout({ ...base, ...copy[kind], index: idx, kind, style: slideStyleOf(pack), ...(kind === "cover" ? { hasBackgroundImage: true, strategy: "generated-context" as const } : {}) });
      expect(() => layoutToSvg(l)).not.toThrow();
      const ids = l.elements.map((e) => e.id);
      expect(ids).toContain("headline");
      expect(ids).toContain("brand-footer");
      if (kind === "list") expect(ids).toEqual(expect.arrayContaining(["item-1", "item-2", "item-3"]));
      if (kind === "cta") expect(ids).toEqual(expect.arrayContaining(["cta-button", "cta-label", "brand-address"]));
      if (kind === "cover") { expect(ids).not.toContain("base"); expect(ids).toContain("shade"); }
      const head = l.elements.find((e) => e.id === "headline");
      expect(head && head.kind === "text" && head.fontFamily?.startsWith(pack.fonts.heading)).toBe(true);
      expect(head && head.kind === "text" && head.text === (pack.carousel.caps ? head.text.toUpperCase() : head.text)).toBe(true);
      const errors = lintSlideLayouts([l]).filter((i) => i.severity === "error");
      expect(errors).toEqual([]);
    });
  }
  it("too much copy throws for the caller to shorten", () => {
    expect(() => buildStyledSlideLayout({ ...base, role: "benefit", headline: "слово ".repeat(40), body: "текст ".repeat(200), index: 1, style: slideStyleOf(POLAR_STYLE) })).toThrow();
  });
  it("kinds from roles and lists", () => {
    expect(slideKindOf("benefit", "x", "", 0, 5)).toBe("cover");
    expect(slideKindOf("cta", "x", "", 4, 5)).toBe("cta");
    expect(slideKindOf("objection", "«x»", "", 2, 5)).toBe("quote");
    expect(slideKindOf("benefit", "x", "a\nb", 2, 5)).toBe("list");
    expect(slideKindOf("benefit", "x", "a", 2, 5)).toBe("content");
    expect(listItems("1) один\n• два\n\n- три")).toEqual(["один", "два", "три"]);
    expect(fontWidthFactor("Oswald, sans-serif", true)).toBeLessThan(fontWidthFactor("Montserrat", true));
  });
  it("copy sync: list items go back into the body; a mixed-case headline stays as written", () => {
    const style = slideStyleOf(HOMESTORY_STYLE);
    const l = buildStyledSlideLayout({ ...base, ...copy.list, index: 2, style });
    const comp = { version: 1, language: "ru", humanReviewRequired: true, slides: [{ number: 1, role: "benefit", copy: { headline: "Что взять с собой", body: "старое" }, visual: { strategy: "typographic", prompt: "x" }, claimsToReview: [] }] };
    const next = syncCopyFromLayouts(comp as never, { 0: l }, "Brand");
    expect(next.slides[0]!.copy.body).toBe("Полотенце и шлёпанцы\nКупальник\nВоду");
    const c = buildStyledSlideLayout({ ...base, ...copy.content, index: 1, style });
    const patched = patchCopyIntoLayout(c, { headline: "Новый заголовок", body: "Текст" }, "Brand");
    expect(patched.elements.find((e) => e.id === "headline")).toMatchObject({ text: "Новый заголовок" });
  });
  it("story placement stays inside the safe zones", () => {
    const p = storyPlacement({ safeTop: 250, safeBottom: 340 });
    expect(p.top).toBeGreaterThanOrEqual(250);
    expect(p.top + p.height).toBeLessThanOrEqual(1920 - 340);
    expect(p.width / p.height).toBeCloseTo(0.8, 2);
  });
});

describe("video style from the pack", () => {
  it("subtitle look, colours, grouping and frame", () => {
    const s = montageStyleFromPack(HOMESTORY_STYLE, "HomeStory", "homestory");
    // HomeStory Reels: big white caps, no box, centred phrase
    expect(s.defaultLook).toBe("phrase");
    expect(s.looks.phrase!.chip).toBeFalsy();
    expect(s.looks.phrase!.color).toBe("#FFFFFF");
    expect(s.looks.phrase!.upper).toBe(true);
    expect(s.palette.accent).toBe(HOMESTORY_STYLE.video.plaque.accent);
    expect(s.group).toEqual({ kind: "phrase", maxWords: 3, maxChars: 18 });
    expect(styleFamilies(s)).toEqual(["Manrope", "Manrope"]);
    const p = montageStyleFromPack(POLAR_STYLE, "Polar", "polar");
    expect(p.defaultLook).toBe("phrase");
    expect(p.group).toEqual({ kind: "phrase", maxWords: POLAR_STYLE.video.subtitles.maxWords, maxChars: POLAR_STYLE.video.subtitles.maxChars });
    expect(styleFamilies(p)[0]).toBe(POLAR_STYLE.fonts.heading);
    expect(frameFromPack(POLAR_STYLE)).toEqual({ format: "reel", fit: "cover", pan: 0.5 });
    // the stored document accepts the style
    const doc = { duration: 10, words: [], cards: [], overlays: [], zooms: [], captionOff: [], style: p };
    expect(MontageDocSchema.safeParse(doc).success).toBe(true);
  });
});

describe("EDL", () => {
  const style = montageStyleFromPack(POLAR_STYLE, "Polar", "polar");
  const words = "Привет это первый визит в клуб купель плюс четыре градуса и сауна потом чай".split(" ").map((text, i) => ({ id: i, text, start: i * 0.8, end: i * 0.8 + 0.6 }));
  const doc = (): MontageDoc => MontageDocSchema.parse({ duration: 12, words, cards: [], overlays: [], zooms: [], captionOff: [], style, cuts: [{ start: 5, end: 6 }] });

  it("cuts are the complement of the kept segments", () => {
    expect(cutsOf([{ src: 0, in: 1, out: 3, speed: 1, focusX: 0.5 }, { src: 0, in: 2.5, out: 5, speed: 1, focusX: 0.5 }, { src: 0, in: 7, out: 12, speed: 1, focusX: 0.5 }], 12).map((c) => [c.start, c.end])).toEqual([[0, 1], [5, 7]]);
  });
  it("checks: order, range, invented numbers, numberless price", () => {
    const e = EdlSchema.parse({ segments: [{ in: 3, out: 5 }, { in: 1, out: 2 }, { in: 4, out: 20 }], plaques: [{ kind: "price", start: 1, end: 2, text: "дёшево" }], intro: { text: "Скидка 30%", hold: 2 } });
    const issues = checkEdl(e, { duration: 12, sourceText: "плюс 4 градуса" });
    expect(issues.join("\n")).toMatch(/по порядку/u);
    expect(issues.join("\n")).toMatch(/выходит за длину/u);
    expect(issues.join("\n")).toMatch(/«30»/u);
    expect(issues.join("\n")).toMatch(/без числа/u);
    expect(checkEdl(EdlSchema.parse({ segments: [{ in: 0, out: 8 }], intro: { text: "Плюс 4 градуса", hold: 2 } }), { duration: 12, sourceText: "плюс 4 градуса" })).toEqual([]);
  });
  it("apply: cuts, frame, captions from the transcript, emphasis, intro/outro, cover — and the doc still validates", () => {
    const edl = EdlSchema.parse({
      format: "reel", segments: [{ in: 0, out: 4, focusX: 0.2 }, { in: 6.4, out: 11.6, focusX: 0.6 }],
      subtitles: { lines: [{ start: 0, end: 1.5 }], emphasis: ["купель"] },
      intro: { text: "Первый визит", hold: 2 }, outro: { text: "Записаться · Piņķi", hold: 3 }, cover: { time: 7, title: "Первый визит" },
      plaques: [{ kind: "list", start: 7, end: 9, text: "купель\nсауна\nчай" }], zooms: [{ start: 2, end: 3, scale: 1.03 }],
    });
    const { doc: out, warnings } = applyEdl(doc(), edl, { style, frame: frameFromPack(POLAR_STYLE) });
    expect(out.cuts!.map((c) => [c.start, c.end])).toEqual([[4, 6.4], [11.6, 12]]);
    expect(out.frame).toEqual({ format: "reel", fit: "cover", pan: expect.closeTo(0.47, 1) });
    expect(out.cards[0]).toMatchObject({ from: 0, to: 1 });
    expect(out.words.find((w) => w.text === "купель")!.emphasis).toBe(true);
    expect(out.words.map((w) => w.text)).toEqual(words.map((w) => w.text));
    expect(out.overlays.map((o) => o.kind)).toEqual(["hook", "list", "endcard"]);
    expect(out.overlays.at(-1)!.end).toBeCloseTo(11.6);
    expect(out.captionOff.at(-1)).toEqual({ start: 8.6, end: 11.6 });
    expect(out.cover).toEqual({ time: 7, title: "Первый визит" });
    expect(warnings.some((w) => /Музык/u.test(w))).toBe(false);
    expect(parseDoc(out).ok).toBe(true);
  });
  it("speed other than 1 is reported, not silently applied", () => {
    const { warnings } = applyEdl(doc(), EdlSchema.parse({ segments: [{ in: 0, out: 10, speed: 1.5 }] }), { style, frame: frameFromPack(POLAR_STYLE) });
    expect(warnings[0]).toMatch(/скорост/u);
  });
  it("rule-based fallback keeps the person's cuts and invents no text", () => {
    const e = ruleBasedEdl(doc(), { format: "reel", outro: { text: POLAR_STYLE.video.outro.text, hold: 3 } });
    expect(e.segments.map((s) => [s.in, s.out])).toEqual([[0, 5], [6, 12]]);
    expect(e.intro).toBeNull();
    expect(e.plaques).toEqual([]);
    expect(e.outro?.text).toBe(POLAR_STYLE.video.outro.text);
    expect(checkEdl(e, { duration: 12, sourceText: POLAR_STYLE.video.outro.text })).toEqual([]);
  });
});

describe("style learning (pure)", async () => {
  const L = await import("@/lib/content/style-learn");
  it("k-means finds the dominant colours, roles pick a dark surface and a saturated accent", () => {
    const px: Array<[number, number, number]> = [...Array(700).fill([11, 42, 91]), ...Array(200).fill([255, 255, 255]), ...Array(100).fill([60, 200, 200])];
    const cl = L.kmeans(px, 4);
    expect(cl[0]!.hex).toBe("#0B2A5B");
    const roles = L.paletteRoles(cl, POLAR_STYLE.palette);
    expect(roles.surface).toBe("#0B2A5B");
    expect(roles.accent).toBe("#3CC8C8");
    expect(roles.ink).toBe("#FFFFFF");
    expect(L.paletteRoles([], POLAR_STYLE.palette)).toEqual(POLAR_STYLE.palette);
  });
  it("caption stats, best posts, rule-based pack, versions", () => {
    const posts = [
      { id: "a", caption: "Ledus vanna Piņķos ❄️ #polar #cold", media_type: "IMAGE", like_count: 5, comments_count: 0 },
      { id: "b", caption: "Ice talk ar @guest #polar", media_type: "VIDEO", media_product_type: "REELS", like_count: 3, comments_count: 4 },
    ];
    const st = L.captionStats(posts);
    expect(st.language).toBe("lv"); expect(st.hashtagsPerPost).toBe(1.5); expect(st.mentionShare).toBe(0.5); expect(st.types).toEqual({ IMAGE: 1, REELS: 1 });
    expect(L.bestPosts(posts)[0]!.id).toBe("b");
    const pack = L.ruleBasedPack(POLAR_STYLE, [{ hex: "#101820", share: 0.6, lum: 0.01, sat: 0.4 }, { hex: "#FF6600", share: 0.1, lum: 0.3, sat: 1 }], st);
    expect(pack.palette.surface).toBe("#101820"); expect(pack.palette.accent).toBe("#FF6600"); expect(pack.voice.caption.hashtags).toBe(2);
    let s = L.learnStateOf({});
    s = L.withVersion(s, { at: "x", source: "rules", posts: 2, label: "a", pack, summary: "", bestCommon: "", best: [], clusters: [], stats: st });
    s = L.withVersion(s, { at: "y", source: "ai", posts: 2, label: "b", pack: POLAR_STYLE, summary: "", bestCommon: "", best: [], clusters: [], stats: st });
    expect(s.versions.map((v) => v.v)).toEqual([2, 1]); expect(s.applied).toBe(2);
    expect(L.appliedLearned({ ...s, applied: 1 })!.label).toBe("a");
    expect(L.appliedLearned({ ...s, applied: null })).toBeNull();
    // owner chose the default → a new version does not take over
    expect(L.withVersion({ ...s, applied: null }, { at: "z", source: "rules", posts: 1, label: "c", pack, summary: "", bestCommon: "", best: [], clusters: [], stats: st }).applied).toBeNull();
  });
  it("owner overrides stay on top of a learned base", () => {
    const learned = { ...POLAR_STYLE, palette: { ...POLAR_STYLE.palette, accent: "#00FF00" } };
    const p = resolveStylePack("polar", { carousel: { caps: false } }, learned);
    expect(p.palette.accent).toBe("#00FF00"); expect(p.carousel.caps).toBe(false);
    expect(stylePackOverrides("polar", p, learned)).toEqual({ carousel: { caps: false } });
  });
});

describe("masking tokens in a learned pack", () => {
  it("[HANDLE_n] becomes the brand handle, other tokens go, separators stay tidy", () => {
    expect(cleanMaskTokens("Pieraksties · Piņķi · [HANDLE_1]", "polar")).toBe("Pieraksties · Piņķi · @polar_recovery_club");
    expect(cleanMaskTokens("Гость [PERSON_2] · Piņķi", "polar")).toBe("Гость · Piņķi");
    expect(cleanMaskTokens("[PERSON_1] · Riga · [EMAIL_1]", "homestory")).toBe("Riga");
    expect(cleanMaskTokens("Без меток [не токен]", "homestory")).toBe("Без меток [не токен]");
  });
  it("resolveStylePack cleans the learned pack in force and owner diffs stay empty", () => {
    const learned = structuredClone(POLAR_STYLE);
    learned.video.outro.text = "Pieraksties · Piņķi · [HANDLE_1]";
    learned.voice.rules = ["Упоминать [HANDLE_2] гостя"];
    const p = resolveStylePack("polar", {}, learned);
    expect(p.video.outro.text).toBe("Pieraksties · Piņķi · @polar_recovery_club");
    expect(JSON.stringify(p)).not.toMatch(/\[(HANDLE|PERSON|EMAIL|PHONE|IBAN|CARD|ADDR)_\d+\]/);
    expect(stylePackOverrides("polar", p, learned)).toEqual({});
  });
});
