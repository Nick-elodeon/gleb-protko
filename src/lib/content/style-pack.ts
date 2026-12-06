/**
 * Brand style pack: how a brand's content LOOKS and SOUNDS on Instagram — one typed constant per business (code defaults)
 * plus the owner's overrides in `brand.kit_assets.stylePack` (partial, merged over the defaults). Pure: no DB, no network.
 *
 *  - carousel  → `buildStyledSlideLayout` (content-core) through `render.ts buildLayers`
 *  - voice     → the composer's facts (cover formula, arc, slide count, CTA pattern, caption rules)
 *  - video     → `brandMontageStyle` (subtitle look, plaques, grouping), new-project frame, loudness, the EDL agent's brief
 *  - story     → the 9:16 safe zones used by `toStoryJpeg`
 *
 * «Применить стиль бренда» (`applyBrandStyle`) clears the overrides and writes the pack's palette and fonts into the kit, so
 * later edits of these defaults reach the brand without a migration.
 */
import { z } from "zod";
import { SLIDE_KINDS, type SlideStyle } from "@/lib/content-core/carousel-styled-layout";
import { BUNDLED_FONTS } from "@/lib/content/editor/fonts-catalog";

export const STYLE_PACK_VERSION = 1;
type Business = "polar" | "homestory";

const hex = z.string().regex(/^#[\da-f]{6}$/iu);
const bundled = z.string().refine((f) => BUNDLED_FONTS.some((b) => b.family === f), "Шрифт должен быть из списка шрифтов приложения.");
const pos = z.enum(["top", "center", "bottom"]);
const surf = z.enum(["photo", "surface", "alt", "accent"]);
const kinds = <T extends z.ZodType>(t: T) => z.object(Object.fromEntries(SLIDE_KINDS.map((k) => [k, t])) as Record<(typeof SLIDE_KINDS)[number], T>);

export const CarouselStyleSchema = z.object({
  align: z.enum(["left", "center"]),
  caps: z.boolean(),
  headline: z.object({ max: z.number().min(40).max(140), min: z.number().min(36).max(120), lineHeight: z.number().min(0.85).max(1.5), weight: z.number().int().min(400).max(900), tracking: z.number().min(-6).max(10), maxLines: z.number().int().min(1).max(6) }),
  body: z.object({ size: z.number().min(26).max(60), min: z.number().min(24).max(50), lineHeight: z.number().min(1).max(1.8), weight: z.number().int().min(300).max(700), maxLines: z.number().int().min(1).max(10) }),
  kicker: z.object({ show: z.boolean(), bar: z.boolean(), size: z.number().min(20).max(40), tracking: z.number().min(0).max(10), pill: z.boolean().optional() }),
  mark: z.object({ text: z.string().max(24), position: z.enum(["top-center", "top-left", "none"]), size: z.number().min(18).max(40) }).optional(),
  margin: z.object({ side: z.number().min(72).max(200), top: z.number().min(48).max(300), bottom: z.number().min(48).max(300) }),
  position: kinds(pos),
  surfaces: kinds(surf),
  photo: z.object({ overlayOpacity: z.number().min(0).max(0.9), gradient: z.enum(["none", "bottom", "full"]) }),
  decor: z.enum(["none", "orbs", "rule", "frame", "glow"]),
  cta: z.object({ shape: z.enum(["pill", "rect"]), caps: z.boolean() }),
  footer: z.object({ counter: z.boolean(), handle: z.boolean(), logo: z.enum(["end", "start", "none"]), size: z.number().min(24).max(36) }),
});

export const VoiceSchema = z.object({
  /** How slide 1 hooks (a pattern, not a fixed text). */
  coverFormula: z.string().min(10).max(400),
  /** The usual slide arc, in order. */
  arc: z.array(z.string().min(2).max(160)).min(2).max(12),
  slides: z.object({ min: z.number().int().min(1).max(20), max: z.number().int().min(1).max(20) }),
  headlineMaxWords: z.number().int().min(2).max(14),
  bodyMaxChars: z.number().int().min(40).max(400),
  ctaPattern: z.string().min(5).max(300),
  caption: z.object({ tone: z.string().min(10).max(500), maxChars: z.number().int().min(100).max(2200), hashtags: z.number().int().min(0).max(30), emoji: z.string().max(200), structure: z.string().max(400) }),
  rules: z.array(z.string().min(3).max(300)).max(20),
});

export const VideoStyleSchema = z.object({
  aspect: z.enum(["reel", "portrait", "square"]),
  fit: z.enum(["cover", "blur"]),
  subtitles: z.object({
    look: z.enum(["phrase", "word", "karaoke", "block"]), font: z.enum(["heading", "body"]),
    sizePct: z.number().min(3).max(12), weight: z.number().int().min(400).max(900), upper: z.boolean(),
    color: hex, accent: hex, box: z.object({ color: hex, opacity: z.number().min(0).max(1), radiusPct: z.number().min(0).max(10), padPct: z.number().min(0).max(10) }).nullable(),
    stroke: z.boolean(), shadow: z.boolean(), y: z.number().min(0.4).max(0.9), maxLines: z.number().int().min(1).max(4), maxWords: z.number().int().min(1).max(10), maxChars: z.number().int().min(8).max(60),
    wordMode: z.enum(["static", "karaoke", "reveal-pop", "reveal-fade", "reveal-slide", "single"]),
  }),
  plaque: z.object({ dark: hex, light: hex, text: hex, accent: hex }),
  intro: z.object({ hook: z.boolean(), hold: z.number().min(0).max(6), style: z.string().max(300) }),
  outro: z.object({ endcard: z.boolean(), hold: z.number().min(0).max(8), text: z.string().max(300) }),
  pacing: z.object({ maxShotSec: z.number().min(0.5).max(20), targetSec: z.object({ min: z.number().min(3).max(180), max: z.number().min(3).max(180) }), zooms: z.boolean(), notes: z.string().max(400) }),
  music: z.object({ volume: z.number().min(0).max(1), duck: z.boolean(), duckLevel: z.number().min(0).max(1), mood: z.string().max(200) }),
  loudnessLufs: z.number().min(-24).max(-9),
  cover: z.string().max(300),
});

export const StylePackSchema = z.object({
  version: z.number().int(),
  /** Short line in the UI («Стиль по Instagram, ноябрь 2026»). */
  label: z.string().max(120),
  /** Provisional defaults until the real brief is in. */
  provisional: z.boolean(),
  palette: z.object({ surface: hex, alt: hex, ink: hex, body: hex, accent: hex, onAccent: hex, photoInk: hex, overlay: hex }),
  fonts: z.object({ heading: bundled, body: bundled }),
  carousel: CarouselStyleSchema,
  voice: VoiceSchema,
  video: VideoStyleSchema,
  story: z.object({ safeTop: z.number().min(0).max(400), safeBottom: z.number().min(0).max(500) }),
});
export type StylePack = z.infer<typeof StylePackSchema>;

// ------------------------------------------------------------------ defaults (filled from the brand brief)

/**
 * Polar Recovery Club — seeded from @polar_recovery_club (96 posts, «Cold Recovery Club in Riga», Piņķi), 19.11.2026:
 * deep cold blue / navy backgrounds (≈#0B2A5B→#123E82 gradients, icy textures, water and ice), cold concrete-grey interiors with
 * black tubs; white heavy condensed grotesque ALL-CAPS headlines («AUKSTS ŪDENS PĒC TRENIŅA», «KO TAS PATIESĪBĀ DARA?»,
 * «DĀVANU KARTE», «DAY OF COLD», «ICE TALK»), headline top-left or centred, small «POLAR™» wordmark top-centre, small
 * teal pill labels («no 1. septembra»), big time/number typography; talking-head Reels with big white captions + logo;
 * series formats (ICE TALK, DAY OF COLD); orange/red only as a rare warm contrast (sauna). Mostly Latvian, short copy.
 * Condensed grotesque → Oswald (the closest bundled OFL family with Latvian + Cyrillic).
 */
export const POLAR_STYLE: StylePack = {
  version: STYLE_PACK_VERSION, label: "Polar Recovery Club — по Instagram (ноябрь 2026)", provisional: false,
  palette: { surface: "#0B2A5B", alt: "#123E82", ink: "#FFFFFF", body: "#D6E6F7", accent: "#3CC8C8", onAccent: "#06203F", photoInk: "#FFFFFF", overlay: "#071C3D" },
  fonts: { heading: "Oswald", body: "Inter" },
  carousel: {
    align: "left", caps: true,
    headline: { max: 112, min: 64, lineHeight: 1.0, weight: 700, tracking: 0, maxLines: 4 },
    body: { size: 36, min: 28, lineHeight: 1.34, weight: 400, maxLines: 5 },
    kicker: { show: true, bar: false, pill: true, size: 26, tracking: 1 },
    mark: { text: "POLAR", position: "top-center", size: 30 },
    margin: { side: 84, top: 130, bottom: 90 },
    position: { cover: "top", content: "top", list: "top", quote: "center", cta: "center" },
    surfaces: { cover: "photo", content: "surface", list: "surface", quote: "alt", cta: "photo" },
    photo: { overlayOpacity: 0.3, gradient: "bottom" },
    decor: "glow",
    cta: { shape: "pill", caps: true },
    footer: { counter: false, handle: true, logo: "end", size: 24 },
  },
  voice: {
    coverFormula: "Обложка — 2–5 слов КАПСОМ: тема или вопрос («KO TAS PATIESĪBĀ DARA?», «AUKSTS ŪDENS PĒC TRENIŅA»); для анонсов — название формата/события («ICE TALK», «DAY OF COLD», «DĀVANU KARTE») и маленькая метка-дата/условие в бирюзовой плашке (kicker). Без названия клуба (логотип уже на слайде) и без обещаний результата.",
    arc: ["обложка: тема/вопрос или название события", "суть одним фактом или шагом (ONE / TWO…)", "как это у нас: время, температура, тренер, расписание крупными цифрами", "что взять / как записаться", "призыв: записаться, Piņķi"],
    slides: { min: 3, max: 6 }, headlineMaxWords: 6, bodyMaxChars: 110,
    ctaPattern: "Последний слайд: короткий призыв (Pieraksties / Записаться) + Piņķi; цифры (время, дни, «2 BEZMAKSAS APMEKLĒJUMI») только из брифа.",
    caption: { tone: "Коротко и спокойно, по-латышски по умолчанию; можно @упоминание гостя/партнёра.", maxChars: 400, hashtags: 3, emoji: "0–2 из ❄️ 🧊", structure: "1–3 короткие строки: о чём пост → детали (время/место) → призыв; @упоминания гостей; хештеги в конце." },
    rules: ["Без медицинских обещаний и цифр эффекта.", "Числа, даты, часы работы и акции — только из брифа или каталога.", "Серии (ICE TALK, DAY OF COLD) называем латиницей капсом как есть."],
  },
  video: {
    aspect: "reel", fit: "cover",
    subtitles: { look: "phrase", font: "heading", sizePct: 7, weight: 700, upper: true, color: "#FFFFFF", accent: "#3CC8C8", box: null, stroke: false, shadow: true, y: 0.66, maxLines: 2, maxWords: 4, maxChars: 22, wordMode: "reveal-fade" },
    plaque: { dark: "#0B2A5B", light: "#D6E6F7", text: "#FFFFFF", accent: "#3CC8C8" },
    intro: { hook: true, hold: 2.4, style: "Крупный заголовок КАПСОМ первые 2 с (тема или название серии ICE TALK / DAY OF COLD); у гостя — плашка с именем снизу." },
    outro: { endcard: false, hold: 3, text: "Pieraksties · Piņķi · @polar_recovery_club" },
    pacing: { maxShotSec: 3, targetSec: { min: 12, max: 40 }, zooms: true, notes: "Говорящая голова с крупными белыми титрами; вставки воды, льда, пара; спокойный ритм, планы 1,5–3 с." },
    music: { volume: 0.25, duck: true, duckLevel: 0.25, mood: "холодный эмбиент / глубокий бит" },
    loudnessLufs: -14, cover: "Кадр воды/купели или гостя в купели, заголовок 2–4 слова КАПСОМ вверху, POLAR сверху по центру.",
  },
  story: { safeTop: 250, safeBottom: 340 },
};

/**
 * HomeStory Riga — carousel still provisional (warm light surfaces, green accent, serif headlines).
 * Video seeded from @homestory.riga Reels (16 latest, 21.11.2026; best 16,6k «Izpārdošana», 4,3k skit «Когда дизайнера назвали продавщицей»):
 * real people in the showroom/warehouse/on site, natural light, no grading; talking head with big WHITE bold sans ALL-CAPS
 * captions, 2 short lines centred on the chest (y≈0.55), no box, soft shadow; skits keep one small sentence-case line;
 * process clips (installation, renovation) use one short native-style line. Latvian for offers, Russian for skits.
 * Long takes (27–97 s), cuts on phrases, no zoom effects.
 */
export const HOMESTORY_STYLE: StylePack = {
  version: STYLE_PACK_VERSION, label: "HomeStory — видео по Instagram (ноябрь 2026), карусели предварительно", provisional: true,
  palette: { surface: "#F3EFE7", alt: "#E6DED0", ink: "#1F2A24", body: "#3E4A43", accent: "#3D6B52", onAccent: "#FFFFFF", photoInk: "#FFFFFF", overlay: "#1F2A24" },
  fonts: { heading: "Playfair Display", body: "Manrope" },
  carousel: {
    align: "left", caps: false,
    headline: { max: 84, min: 52, lineHeight: 1.08, weight: 700, tracking: -1, maxLines: 4 },
    body: { size: 34, min: 28, lineHeight: 1.4, weight: 400, maxLines: 6 },
    kicker: { show: true, bar: false, size: 24, tracking: 4 },
    margin: { side: 96, top: 120, bottom: 96 },
    position: { cover: "bottom", content: "top", list: "top", quote: "center", cta: "center" },
    surfaces: { cover: "photo", content: "surface", list: "surface", quote: "alt", cta: "surface" },
    photo: { overlayOpacity: 0.1, gradient: "bottom" },
    decor: "rule",
    cta: { shape: "rect", caps: false },
    footer: { counter: true, handle: true, logo: "end", size: 24 },
  },
  voice: {
    coverFormula: "Слайд 1 — результат в интерьере или вопрос клиента (до 6 слов), на «вы», без цен.",
    arc: ["крючок: фото результата или вопрос", "проблема/задача клиента", "решение: ткань, свет, крепление", "детали работы мастерской", "приглашение на консультацию"],
    slides: { min: 5, max: 8 }, headlineMaxWords: 6, bodyMaxChars: 110,
    ctaPattern: "Последний слайд: «Записаться на консультацию» + адрес шоурума и сайт.",
    caption: { tone: "Тёпло и внимательно, на «вы», как дизайнер с образцами тканей.", maxChars: 900, hashtags: 5, emoji: "0–1", structure: "Строка-продолжение слайда 1 → 2–3 абзаца с конкретикой → приглашение → хештеги." },
    rules: ["Не называть цены и сроки, которых нет в брифе.", "Говорим про свет, фактуру, уют и аккуратную работу."],
  },
  video: {
    aspect: "reel", fit: "cover",
    subtitles: { look: "phrase", font: "body", sizePct: 6.6, weight: 800, upper: true, color: "#FFFFFF", accent: "#FFFFFF", box: null, stroke: false, shadow: true, y: 0.56, maxLines: 2, maxWords: 3, maxChars: 18, wordMode: "static" },
    plaque: { dark: "#1F2A24", light: "#FFFFFF", text: "#FFFFFF", accent: "#3D6B52" },
    intro: { hook: true, hold: 2.2, style: "Первые слова крупно капсом поверх живого кадра (ИЗПАРДОШАНА САКАС / тема), без отдельного титульного экрана; у сценки — одна строка-ситуация обычным регистром." },
    outro: { endcard: false, hold: 2.5, text: "Консультация · Brīvības 148A-2 · homestory-riga.com" },
    pacing: { maxShotSec: 8, targetSec: { min: 20, max: 60 }, zooms: false, notes: "Живые длинные планы: человек в шоуруме/на складе/на объекте говорит в камеру; резать по фразам, без эффектов и зумов; процесс монтажа — короткие куски с одной подписью." },
    music: { volume: 0.18, duck: true, duckLevel: 0.2, mood: "фоновая, голос главный; у сценок — оригинальный звук" },
    loudnessLufs: -14, cover: "Человек в интерьере/шоуруме, 2–3 слова капсом белым по центру.",
  },
  story: { safeTop: 250, safeBottom: 340 },
};

export const STYLE_PACK_DEFAULTS: Record<Business, StylePack> = { polar: POLAR_STYLE, homestory: HOMESTORY_STYLE };

/** The brands' own public Instagram handles (the learned pack is written by a model that saw them masked). */
export const BRAND_HANDLES: Record<Business, string> = { polar: "@polar_recovery_club", homestory: "@homestory.riga" };

const MASK_TOKEN = /\[(EMAIL|PHONE|IBAN|CARD|ADDR|HANDLE|PERSON)_\d+\]/g;

/** One string without masking tokens: `[HANDLE_n]` → the brand's own handle, any other token dropped, separators tidied. */
export function cleanMaskTokens(text: string, business: Business): string {
  if (!text.includes("[")) return text;
  return text.replace(MASK_TOKEN, (_m, kind: string) => (kind === "HANDLE" ? BRAND_HANDLES[business] : ""))
    .replace(/(?:\s*·\s*){2,}/g, " · ").replace(/^\s*·\s*|\s*·\s*$/g, "").replace(/[ \t]{2,}/g, " ").trim();
}

/** Every string of a learned pack without masking tokens (the model writes `[HANDLE_1]` where it saw a masked @handle). */
export function cleanPackTokens<T>(value: T, business: Business): T {
  if (typeof value === "string") return cleanMaskTokens(value, business) as T;
  if (Array.isArray(value)) return value.map((v) => cleanPackTokens(v, business)) as T;
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, cleanPackTokens(v, business)])) as T;
  return value;
}

// ------------------------------------------------------------------ merge

const isObj = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === "object" && !Array.isArray(v);

/** Deep merge: objects merge key by key, arrays and scalars replace; `undefined`/`null` in the override keep the base. */
export function deepMerge<T>(base: T, over: unknown): T {
  if (!isObj(base) || !isObj(over)) return (over === undefined || over === null ? base : (over as T));
  const out: Record<string, unknown> = { ...base };
  for (const [k, v] of Object.entries(over)) {
    if (!(k in base)) continue; // unknown keys are dropped
    if (k === "box" && v === null) { out[k] = null; continue; }
    out[k] = deepMerge((base as Record<string, unknown>)[k], v);
  }
  return out as T;
}

/**
 * The pack in force: the code default of the business with the owner's stored overrides on top. An override that would make
 * the pack invalid is dropped key by key (top-level section), so one bad value never breaks the brand.
 */
export function resolveStylePack(business: Business, stored: unknown, learned?: StylePack | null): StylePack {
  // base: the learned pack in force (from the brand's Instagram), else the code default; the owner's overrides win over both
  const base = learned && StylePackSchema.safeParse(learned).success ? cleanPackTokens(learned, business) : STYLE_PACK_DEFAULTS[business];
  if (!isObj(stored)) return base;
  let pack = base;
  for (const [k, v] of Object.entries(stored)) {
    if (k === "version" || k === "label" || k === "provisional") continue;
    const next = deepMerge(pack, { [k]: v });
    if (StylePackSchema.safeParse(next).success) pack = next;
  }
  return pack;
}

/** Only the keys that differ from the base (what is stored as the owner's edits). Base = the learned pack in force or the default. */
export function stylePackOverrides(business: Business, pack: unknown, learned?: StylePack | null): Record<string, unknown> {
  const base = (learned ? cleanPackTokens(learned, business) : STYLE_PACK_DEFAULTS[business]) as unknown as Record<string, unknown>;
  const walk = (b: unknown, p: unknown): unknown => {
    if (isObj(b) && isObj(p)) {
      const o: Record<string, unknown> = {};
      for (const k of Object.keys(b)) { if (!(k in p)) continue; const d = walk(b[k], p[k]); if (d !== undefined) o[k] = d; }
      return Object.keys(o).length ? o : undefined;
    }
    return JSON.stringify(b) === JSON.stringify(p) ? undefined : p;
  };
  return (walk(base, pack) as Record<string, unknown> | undefined) ?? {};
}

/** Brand colours in kit order (surface first, then accent…), as the editor palette and the lint see them. */
export const packPaletteList = (p: StylePack) => [...new Set([p.palette.surface, p.palette.accent, p.palette.alt, p.palette.ink, p.palette.body].map((c) => c.toUpperCase()))];

/**
 * The slide style for the layout. When the owner changed the kit palette away from the pack, the owner's colours win:
 * surface = first colour, accent = second (the old kit semantics), text colours follow contrast in the layout.
 */
export function slideStyleOf(pack: StylePack, kitPalette?: string[]): SlideStyle {
  const own = (kitPalette ?? []).map((c) => c.toUpperCase());
  const p = { ...pack.palette };
  const packList = packPaletteList(pack);
  if (own.length && !(own.includes(p.surface.toUpperCase()) && own.includes(p.accent.toUpperCase())) && own.join() !== packList.join()) {
    p.surface = own[0]!; p.accent = own[1] ?? own[0]!; p.alt = own[2] ?? own[0]!;
  }
  return { ...pack.carousel, fonts: pack.fonts, palette: p };
}

/** What the composer may know about the visual and verbal structure (C0: the brand's own style rules). */
export function voiceForPrompt(pack: StylePack) {
  const v = pack.voice;
  return {
    coverFormula: v.coverFormula, slideArc: v.arc, slideCount: v.slides, headlineMaxWords: v.headlineMaxWords, bodyMaxChars: v.bodyMaxChars,
    ctaPattern: v.ctaPattern, caption: v.caption, styleRules: v.rules,
    layout: { headlineCaps: pack.carousel.caps, align: pack.carousel.align, listSlides: "для списка пиши пункты в body с новой строки (2–4 пункта)", quoteSlides: "цитата — заголовок в кавычках «…»" },
  };
}

/** Brief of the video style for the EDL/planner model (no colours needed by the model beyond names). */
export function videoForPrompt(pack: StylePack) {
  const v = pack.video;
  return {
    aspect: v.aspect, pacing: v.pacing, intro: v.intro, outro: v.outro, music: v.music, cover: v.cover,
    subtitles: { look: v.subtitles.look, upper: v.subtitles.upper, maxWords: v.subtitles.maxWords, maxChars: v.subtitles.maxChars, maxLines: v.subtitles.maxLines },
    voice: { tone: pack.voice.caption.tone, rules: pack.voice.rules },
  };
}
