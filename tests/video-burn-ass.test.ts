/** «Готовый ролик + титры» (server): words → cards → ASS. Pure. */
import { describe, it, expect } from "vitest";
import { assEscape, assFromWords, assTime, buildAss, CAPTION_LOOK, SAFE, splitCards, usableWords, wrapLines } from "@/lib/video-editor/burn-ass";
import { burnFilter, videoKbpsCap } from "@/lib/video-editor/burn-captions";
import { captionsCeilingMs, jobPercent, jobSig } from "@/lib/video-editor/video-job";

const w = (text: string, start: number, end: number) => ({ text, start, end });

describe("splitCards: фразы и тайминги", () => {
  it("делит по паузе и по концу предложения", () => {
    const cards = splitCards([w("Sveiki", 0, 0.4), w("visiem.", 0.45, 0.9), w("Šodien", 1.0, 1.4), w("mēs", 1.45, 1.6), w("runāsim", 1.65, 2.1), w("par", 3.2, 3.4), w("ledu", 3.45, 3.8)]);
    expect(cards.map((c) => c.text)).toEqual(["Sveiki visiem.", "Šodien mēs runāsim", "par ledu"]);
  });
  it("не больше 5 слов и 36 знаков в карточке", () => {
    const words = Array.from({ length: 12 }, (_, i) => w(`слово${i}`, i * 0.3, i * 0.3 + 0.25));
    for (const c of splitCards(words)) {
      expect(c.text.split(" ").length).toBeLessThanOrEqual(CAPTION_LOOK.maxWords);
      expect(c.text.length).toBeLessThanOrEqual(CAPTION_LOOK.maxCharsLine * CAPTION_LOOK.maxLines);
    }
  });
  it("запятая закрывает карточку, когда в ней уже 3 слова", () => {
    const c = splitCards([w("Tas", 0, 0.2), w("ir", 0.25, 0.4), w("labi,", 0.45, 0.8), w("bet", 0.85, 1.1), w("dārgi", 1.15, 1.5)]);
    expect(c.map((x) => x.text)).toEqual(["Tas ir labi,", "bet dārgi"]);
  });
  it("карточки не пересекаются, не выходят за длину видео, показываются не короче minShow там, где есть место", () => {
    const cards = splitCards([w("a", 0, 0.1), w("b", 1.2, 1.3), w("c", 1.35, 1.4), w("d", 9.8, 10.2)], 10);
    for (let i = 0; i < cards.length; i++) {
      expect(cards[i].end).toBeGreaterThan(cards[i].start);
      expect(cards[i].end).toBeLessThanOrEqual(10);
      if (i) expect(cards[i].start).toBeGreaterThanOrEqual(cards[i - 1].end - 0.001);
    }
    expect(cards[0].end - cards[0].start).toBeGreaterThanOrEqual(CAPTION_LOOK.minShow - 0.001);
    expect(cards.at(-1)!.text).toBe("d");
  });
  it("мусор отбрасывается: пустой текст, NaN, отрицательное время, слова после конца видео; конец ≤ начала чинится", () => {
    const u = usableWords([w("", 0, 1), w("x", NaN, 1), w("y", -1, 1), w("ok", 1, 1), w("late", 12, 13)], 10);
    expect(u).toEqual([w("ok", 1, 1.12)]);
    expect(splitCards([])).toEqual([]);
  });
  it("слова не по порядку сортируются", () => {
    expect(splitCards([w("b", 0.3, 0.5), w("a", 0, 0.2)])[0].text).toBe("a b");
  });
});

describe("wrapLines / assEscape / assTime", () => {
  it("короткое остаётся строкой, длинное — две ровные строки; одно длинное слово не рвётся", () => {
    expect(wrapLines("Sveiki visiem")).toEqual(["Sveiki visiem"]);
    const two = wrapLines("Šodien mēs runāsim par ledu");
    expect(two).toHaveLength(2);
    expect(Math.max(...two.map((l) => l.length))).toBeLessThanOrEqual(CAPTION_LOOK.maxCharsLine);
    expect(wrapLines("Elektroenerģētika")).toEqual(["Elektroenerģētika"]);
  });
  it("экранирование: нет фигурных скобок, обратных слэшей и переводов строк", () => {
    expect(assEscape("a{\\b1}b\\Nc\nd")).toBe("a(b1)bNc d");
  });
  it("время ASS", () => {
    expect(assTime(0)).toBe("0:00:00.00");
    expect(assTime(61.234)).toBe("0:01:01.23");
    expect(assTime(3725.5)).toBe("1:02:05.50");
  });
});

describe("buildAss: безопасные зоны Reels и шрифт", () => {
  const ass = assFromWords([w("Sveiki", 0.2, 0.6), w("pasaule", 0.65, 1.2)], 5);
  it("холст 1080×1920, Manrope жирный, контур, низ экрана выше нижней панели", () => {
    expect(ass).toContain("PlayResX: 1080");
    expect(ass).toContain("PlayResY: 1920");
    const style = ass.split("\n").find((l) => l.startsWith("Style:"))!.split(",");
    expect(style[1]).toBe("Manrope");
    expect(Number(style[2])).toBeGreaterThanOrEqual(70); // крупный
    expect(style[7]).toBe("-1"); // bold
    expect(Number(style[16])).toBeGreaterThanOrEqual(5); // outline
    expect(style[18]).toBe("2"); // bottom centre
    const marginV = Number(style[21]);
    expect(marginV).toBeGreaterThanOrEqual(SAFE.bottom); // не заходит в нижнюю панель
    expect(1920 - marginV).toBeGreaterThan(1280 - 1); // низ блока в нижней трети
    expect(Number(style[20])).toBeGreaterThanOrEqual(SAFE.right); // правая колонка иконок свободна
  });
  it("одна реплика на карточку, кириллица и латышские буквы целы", () => {
    const cyr = buildAss(splitCards([w("Привет,", 0, 0.5), w("мир", 0.6, 1)]));
    expect(cyr).toContain("Привет, мир");
    expect(ass.match(/^Dialogue:/gmu)).toHaveLength(1);
    expect(ass).toContain("Dialogue: 0,0:00:00.15,");
  });
});

describe("ffmpeg: фильтр и битрейт", () => {
  it("вертикальное — кроп без размытия, горизонтальное — размытый фон; титры (ass + fontsdir) всегда сверху, 30 к/с", () => {
    const v = burnFilter({ width: 1080, height: 1920 }, "cap.ass", "/app/assets/fonts");
    expect(v).not.toContain("boxblur");
    expect(v).toContain("fps=30");
    expect(v).toContain("ass=filename='cap.ass':fontsdir='/app/assets/fonts'");
    expect(burnFilter({ width: 1920, height: 1080 }, "cap.ass", "/f")).toContain("boxblur");
    expect(burnFilter({ width: 1080, height: 1920 }, "cap.ass", "/f").endsWith("format=yuv420p[outv]")).toBe(true);
  });
  it("битрейт: 10 минут укладываются в 300 МБ", () => {
    const k = videoKbpsCap(600, 300 * 1024 * 1024);
    expect(((k + 160) * 1000 * 600) / 8).toBeLessThan(300 * 1024 * 1024);
    expect(videoKbpsCap(10, 300 * 1024 * 1024)).toBe(8000);
  });
});

describe("задача: проценты, подпись, потолок", () => {
  it("процент растёт по этапам и внутри этапа, 100 только у done", () => {
    const seq = (["prepare", "speech", "render", "save"] as const).map((s) => jobPercent("captions", s, 0));
    expect(seq).toEqual([...seq].sort((a, b) => a - b));
    expect(jobPercent("captions", "speech", 0.5)).toBeGreaterThan(jobPercent("captions", "speech", 0));
    expect(jobPercent("captions", "save", 1)).toBeLessThan(100);
    expect(jobPercent("montage", "choose", 1)).toBeLessThan(jobPercent("montage", "render", 0) + 1);
  });
  it("одинаковый запрос — одна подпись; другой язык / другой человек — другая", () => {
    const a = { mode: "captions" as const, business: "polar" as const, materialId: "m1" };
    expect(jobSig("u", a)).toBe(jobSig("u", { ...a }));
    expect(jobSig("u", a)).not.toBe(jobSig("u", { ...a, speechLanguage: "lv" }));
    expect(jobSig("u", a)).not.toBe(jobSig("v", a));
  });
  it("потолок: 20 мин + 4× видео, не больше 90", () => {
    expect(captionsCeilingMs(60)).toBe(24 * 60_000);
    expect(captionsCeilingMs(600)).toBe(60 * 60_000);
    expect(captionsCeilingMs(100_000)).toBe(90 * 60_000);
  });
});
