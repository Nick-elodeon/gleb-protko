/**
 * Wave 0–2 AI functions moved from `src/lib/ai.ts` (3A). Prompts, schemas and return values are unchanged; the calls
 * now go through the gateway (policy, budget, `ai_runs`). When the gateway refuses (no key, pause, budget) the
 * functions degrade the way the callers already handle a missing key: empty description, the no-AI draft, an error
 * for the weekly report (the caller prints «AI-разбор недоступен: …»).
 */
import { POLAR_ETHICS, claimHitIn } from "@/lib/content/health-claims";
import sharp from "sharp";
import { z } from "zod";
import { templatesFor, templateById } from "@/templates";
import type { Brand, Lang } from "../db/schema";
import type { AiContentBlockParam } from "./client";
import { callModel, AiUnavailable } from "./gateway";
import { wrapUntrusted } from "./untrusted";
import { aiGateForAsset } from "../pool/gate";
import { cyrillicWords, languageLeak, postTexts } from "../content/language-guard";

/** Legacy callers as agents (for «ИИ и бюджет»; they are not run through runAgent). */
export const LEGACY_AGENTS = [
  { key: "describe_image", title: "Описание фото", purpose: "Описывает загруженное фото и ставит теги для контент-менеджера.", model: "fast" as const },
  { key: "content_writer", title: "Тексты постов", purpose: "Пишет кадры и подпись поста по брифу и материалам (уходит на согласование).", model: "main" as const },
  { key: "weekly_report", title: "Недельный отчёт", purpose: "Короткий разбор недели по цифрам для владельца.", model: "main" as const },
  { key: "assistant", title: "Джарвис", purpose: "Команды текстом и голосом: цифры, планы, создание контента на согласование.", model: "main" as const },
  { key: "ads_office", title: "Офис маркетологов (Google Ads)", purpose: "Несколько ролей (PPC-специалист, перформанс-маркетолог, аналитик, эксперт по рынку Риги, адвокат дьявола) разбирают цифры кабинета Google и сводят один отчёт с действиями. Кабинет не меняется.", model: "main" as const },
  { key: "video_claude_montage", title: "Автомонтаж ролика", purpose: "По стоп-кадрам и расшифровке речи монтирует ролик: склейки, титры и свои анимации кодом под смысл ролика.", model: "main" as const },
  { key: "video_montage_genre", title: "Жанр ролика для автомонтажа", purpose: "Когда правила не уверены, по началу речи и шести кадрам называет до трёх жанров ролика; человек подтверждает жанр одним нажатием.", model: "fast" as const },
  { key: "video_montage_judge", title: "Оценка готового монтажа", purpose: "Независимо читает только текст начала ролика и плашек и ставит 1–5 за хук и конкретику; без видео, звука и кадров.", model: "fast" as const },
  { key: "video_montage_intent", title: "Что сделать с роликом", purpose: "Читает только текст задания к ролику и отвечает, оставить видео целиком или резать, нужны ли плашки, титры и подсъёмы и на каком языке; без видео, звука и кадров.", model: "fast" as const },
  { key: "video_montage_reference", title: "Монтаж по примеру", purpose: "По шести маленьким кадрам ролика-примера описывает только его вид (титры, хук, плотность текста) закрытыми списками; ни слова и ни лица из примера.", model: "fast" as const },
  { key: "video_montage_asr", title: "Точный текст титров", purpose: "Слышит кусок звука ролика (до 100 с) и пишет слова дословно с правильным написанием названий бренда; время слов берётся из распознавания в браузере. Вторая модель отдельно перепроверяет числа.", model: "main" as const },
  { key: "seo_topic_plan", title: "Темы SEO-календаря", purpose: "Пишет рабочие названия и группы для тем из ключевых запросов бизнеса (только запросы и описание бренда, без данных клиентов).", model: "fast" as const },
];

const LANG_NAME: Record<Lang, string> = { lv: "латышском", ru: "русском", en: "английском" };

type BrandBiz = "polar" | "homestory";
export type BrandPromptBrand = Pick<Brand, "name" | "handle" | "address" | "bookingUrl" | "tone" | "forbiddenClaims" | "ctas"> & {
  kitAssets?: Record<string, unknown>; about?: string | null; id?: number; business?: BrandBiz;
};
/** Business facts for the system prompt (loaded by `brandPromptFacts`; the brand's own C0/C1 text, health sentences removed). */
export type BrandPromptExtra = { knowledge?: string; prices?: string[]; topics?: string[] };

/** Which business a brand row is: explicit `business`, the kit row id (1 Polar, 2 HomeStory), else the name. */
export function businessOfBrand(b: { business?: BrandBiz; id?: number; name?: string; handle?: string }): BrandBiz {
  if (b.business === "polar" || b.business === "homestory") return b.business;
  if (b.id === 2) return "homestory";
  if (b.id === 1) return "polar";
  return /home\s*story/i.test(`${b.name ?? ""} ${b.handle ?? ""}`) ? "homestory" : "polar";
}

const DEFAULT_ABOUT: Record<BrandBiz, string> = {
  polar: "клуб восстановления в Пиньки недалеко от Риги: купели с холодной водой (+4 °C и +7 °C), сауна, дыхательные практики с тренером, чай после сессии; клуб также продаёт и устанавливает домашние купели (home tubs).",
  homestory: "студия текстиля для дома в Риге: шторы и тюль на заказ, блэкаут, пошив и подшив, карнизы, замер и монтаж, чистка и уход за шторами.",
};

/**
 * System prompt of the post writer, per business: who we are (brand kit «about»), tone and voice, knowledge, price facts,
 * forbidden claims and the topics the brand talks about. HomeStory never gets Polar's plunges; Polar never gets health claims.
 */
export function brandSystemPrompt(brand: BrandPromptBrand, extra: BrandPromptExtra = {}) {
  const biz = businessOfBrand(brand);
  // «Правки для ИИ» of the owner (brand kit): standing corrections for every generated text.
  const notes = typeof brand.kitAssets?.aiNotes === "string" ? brand.kitAssets.aiNotes.trim().slice(0, 2000) : "";
  const about = (brand.about ?? "").trim().slice(0, 1200) || DEFAULT_ABOUT[biz];
  const where = brand.address ? `, ${brand.address}` : "";
  const lines = biz === "homestory"
    ? [
      `Ты — контент-ассистент ${brand.name} (${brand.handle})${where}, Рига.`,
      `Чем занимаемся: ${about}`,
      "Пиши только о текстиле, шторах, свете и уходе за тканями: у владельца есть другой бренд с другой темой — его услуги, воду и баню в текстах HomeStory не упоминай.",
      `Заказ и консультация: ${brand.bookingUrl || "в директ"}. Ссылки в сторис через API добавить нельзя — пиши «ссылка в профиле» или «напишите в директ».`,
      "Не обещай вывести любое пятно и «вечную» чистоту; цены и сроки — только из фактов ниже.",
    ]
    : [
      `Ты — контент-ассистент клуба ${brand.name} (${brand.handle})${where}, недалеко от Риги.`,
      `Что есть в клубе: ${about}`,
      `Запись: ${brand.bookingUrl}. Ссылки в сторис через API добавить нельзя — в тексте пиши «запись по ссылке в профиле».`,
      POLAR_ETHICS,
    ];
  const knowledge = (extra.knowledge ?? "").trim().slice(0, 2500);
  const prices = (extra.prices ?? []).slice(0, 25);
  const topics = (extra.topics ?? []).filter(Boolean).slice(0, 12);
  return [
    ...lines,
    `Тон: ${brand.tone}`,
    `Запреты: ${brand.forbiddenClaims}`,
    ...(topics.length ? [`Темы бренда (рубрики): ${topics.join("; ")}.`] : []),
    ...(prices.length ? [`Цены и услуги (единственный источник цифр):\n${prices.join("\n")}`] : []),
    ...(knowledge ? [`Знания бренда (факты, можно опираться):\n${knowledge}`] : []),
    ...(notes ? [`Правки владельца (соблюдай всегда): ${notes}`] : []),
    "Пиши подпись на языке поста естественно, как носитель, а не переводом. Латышский пиши грамотно, с диакритикой (ā, č, ē, ģ, ī, ķ, ļ, ņ, š, ū, ž). Не смешивай языки в одном тексте.",
    "Никогда не выдумывай факты, цены, скидки, даты и отзывы, которых нет в брифе или фактах выше. Если для оффера нет данных — делай не оффер, а атмосферный/образовательный контент.",
  ].join("\n");
}

/** Knowledge (~2500 chars), active price items and rubric labels of a business for `brandSystemPrompt`. Never throws. */
export async function brandPromptFacts(business: BrandBiz): Promise<BrandPromptExtra> {
  const out: BrandPromptExtra = {};
  try {
    const { knowledgeForPrompt } = await import("../content/carousel/knowledge");
    const rows = await knowledgeForPrompt(business, 2500);
    out.knowledge = rows.map((k) => `${k.title}: ${k.text}`.trim()).join("\n").slice(0, 2500);
  } catch { /* no knowledge */ }
  try {
    const { db, schema } = await import("../db");
    const { and, eq, asc } = await import("drizzle-orm");
    const P = schema.priceItems;
    const rows = await db().select({ group: P.group, name: P.name, unit: P.unit, price: P.price, min: P.durationMin }).from(P)
      .where(and(eq(P.business, business), eq(P.active, true))).orderBy(asc(P.sort), asc(P.name)).limit(25);
    out.prices = rows.filter((r) => Number(r.price) > 0).map((r) => `${r.group ? `${r.group} · ` : ""}${r.name} — ${Number(r.price)} € / ${r.unit}${r.min ? ` (${r.min} мин)` : ""}`);
  } catch { /* no prices */ }
  try {
    const { getSetting } = await import("../settings");
    const { normalizeRubrics } = await import("../content/d/pure");
    out.topics = normalizeRubrics(await getSetting("content.pillars", business), business).map((r) => r.label);
  } catch { /* defaults are fine */ }
  return out;
}

// ------------------------------------------------------------- image description

export async function imageForClaude(buf: Buffer) {
  const small = await sharp(buf).rotate().resize(1024, 1024, { fit: "inside" }).jpeg({ quality: 80 }).toBuffer();
  return { type: "image" as const, source: { type: "base64" as const, media_type: "image/jpeg" as const, data: small.toString("base64") } };
}

const DescribeSchema = z.object({ description: z.string(), tags: z.array(z.string()).max(12) });

/**
 * Describe a photo / video frame of a pool material. M0-1: the pool gate (`aiMayDescribe`) decides BEFORE the call: without
 * a material (`assetId`), with faces/people, unchecked people, minors, a sensitive caption or C3/C4 the model is not called
 * and the result is empty (a person writes the description). The gateway checks the declared asset again.
 */
export async function describeImage(buf: Buffer, ref?: { assetId: string }): Promise<z.infer<typeof DescribeSchema>> {
  const gate = await aiGateForAsset(ref?.assetId);
  if (!gate.ok) return { description: "", tags: [] };
  const withPeople = gate.material?.peopleState !== "none";
  let res;
  try {
    ({ message: res } = await callModel({
    agentKey: "describe_image", tier: "fast", dataClasses: [withPeople ? "C2" : "C1"], logInput: { image: "jpeg 1024px", assetId: ref!.assetId },
    inlineImageAssetIds: [ref!.assetId], business: gate.material?.business ?? null,
    maxTokens: 400,
    tools: [{
      name: "save",
      description: "Сохранить описание фото",
      input_schema: {
        type: "object",
        properties: {
          description: { type: "string", description: "1–2 предложения по-русски: что в кадре, настроение, есть ли люди/лица, где свободное место для текста. Без возраста, телосложения, здоровья и национальности людей" },
          tags: { type: "array", items: { type: "string" }, description: "до 12 тегов: купель, сауна, лёд, люди, атлет, интерьер, утро, вечер, крупный план… Без тегов о возрасте, телосложении, здоровье, национальности" },
        },
        required: ["description", "tags"],
      },
    }],
    toolChoice: { type: "tool", name: "save" },
    messages: [{ role: "user", content: [await imageForClaude(buf), { type: "text", text: "Опиши фото для контент-менеджера." }] }],
    }));
  } catch (e) {
    // No key / pause / budget: «описание пустое, теги вручную» (SPEC §7).
    if (e instanceof AiUnavailable) return { description: "", tags: [] };
    throw e;
  }
  const block = res.content.find((b) => b.type === "tool_use");
  return DescribeSchema.parse(block && "input" in block ? block.input : { description: "", tags: [] });
}

// ------------------------------------------------------------- post generation

export const GeneratedSchema = z.object({
  pillar: z.enum(["experience", "education", "community", "offer", "results", "home_tubs"]),
  frames: z.array(z.object({
    template: z.string(),
    assetIndex: z.number().int().nullable().optional(),
    fields: z.record(z.string(), z.string()),
  })).min(1).max(10),
  caption: z.string(),
  hashtags: z.array(z.string()).max(15),
  coverTitle: z.string().optional(),
  rationale: z.string().optional(),
});
export type Generated = z.infer<typeof GeneratedSchema>;

export type GenerateInput = {
  format: "story" | "post" | "carousel" | "reel";
  language: Lang;
  brief: string;
  assets: { index: number; kind: string; description?: string | null; transcript?: string | null }[];
  brand: BrandPromptBrand & { hashtags: string[] };
  /** Business facts for the system prompt; loaded by `generatePost` when absent. */
  facts?: BrandPromptExtra;
  /** For "rewrite": previous output + what to change. */
  previous?: { frames: unknown; caption: string } | null;
  instruction?: string | null;
  /** internal: this call is the one redo after a brand-claim hit (health-claims.ts) */
  claimRedo?: boolean;
  /** internal: the one redo after foreign-language words were found in the text (language-guard.ts) */
  langRedo?: boolean;
  /** Up to 2 images to show the model directly (first frames). M0-1: each names its asset; the gateway checks the class. */
  images?: { assetId: string; data: Buffer }[];
};

function formatRules(format: GenerateInput["format"], assetCount: number) {
  switch (format) {
    case "story":
      return `Сделай серию из 1–${Math.max(1, Math.min(5, assetCount || 3))} сторис-кадров (по одному кадру на фото, плюс можно 1 кадр без фото: story_offer/story_question/story_fact). ` +
        "У сторис нет подписи: caption оставь пустой строкой и hashtags пустым массивом, никаких заметок и пояснений владельцу в тексте (для пояснения есть поле rationale). Последний кадр — призыв.";
    case "post":
      return "Сделай ровно 1 кадр поста (шаблон post_*) и полноценную подпись: хук в первой строке, 3–6 коротких абзацев, призыв в конце.";
    case "carousel":
      return "Сделай карусель из 4–8 слайдов: первый slide_cover, затем slide_point (по одной мысли на слайд), последний slide_cta. Подпись — развёрнутая, с хуком и призывом сохранить/записаться.";
    case "reel":
      return "Сделай 1 кадр: reel_cover (заголовок обложки ≤40 знаков, assetIndex = видео). Финальной карточки нет никогда. coverTitle = заголовок обложки. " +
        "Подпись к Reels: первая строка — крючок до 125 знаков (видна без «ещё»), всего 150–600 знаков, 1–3 коротких абзаца по тому, что реально сказано и показано в ролике (расшифровка речи ниже), один призыв в конце.";
  }
}

export async function generatePost(input: GenerateInput): Promise<Generated> {
  const business = businessOfBrand(input.brand);
  const facts = input.facts ?? (await brandPromptFacts(business).catch(() => ({})));
  const allowed = templatesFor(input.format);
  const catalog = allowed.map((t) => ({
    id: t.id, title: t.title, about: t.description, photo: t.photo,
    fields: t.fields.map((f) => `${f.key} (≤${f.max}${f.required ? ", обязательно" : ""}${f.multiline ? ", пункты с новой строки" : ""})`),
  }));
  const assetsText = input.assets.length
    ? input.assets.map((a) => `#${a.index} ${a.kind}: ${a.description ?? "без описания"}${a.transcript ? ` | речь: «${a.transcript.slice(0, input.format === "reel" ? 4000 : 600)}»` : ""}`).join("\n")
    : "Материалов нет — используй шаблоны без фото.";
  // S8 (03-spec §8): descriptions and speech of the materials may be forwarded third-party text («#материал …», a forwarded post): it goes to the model
  // only inside <untrusted>, as data, and the call is an `untrusted` one (the only tool is the forced output tool).
  const materialsBlock = input.assets.length ? wrapUntrusted([{ source: "материалы владельца (описания и речь)", text: assetsText }]) : assetsText;

  const user = [
    `Формат: ${input.format}. Язык: пиши на ${LANG_NAME[input.language]} языке — естественно, как пишет носитель, не переводом${input.language === "lv" ? ", с диакритикой" : ""}.`,
    formatRules(input.format, input.assets.filter((a) => a.kind === "image").length),
    `Бриф от владельца: ${input.brief || "(пусто — придумай уместный контент по материалам)"}`,
    `Материалы:\n${materialsBlock}`,
    `Доступные шаблоны (используй только их, соблюдай лимиты знаков — это жёсткие ограничения макета):\n${JSON.stringify(catalog, null, 1)}`,
    `Призыв по умолчанию: «${input.brand.ctas[input.language]}». Базовые хэштеги бренда: ${input.brand.hashtags.join(" ")}. Всего хэштегов не больше 5.`,
    input.previous ? `Предыдущая версия:\n${JSON.stringify(input.previous)}\nЧто изменить: ${input.instruction ?? ""}` : "",
  ].filter(Boolean).join("\n\n");

  const content: AiContentBlockParam[] = [];
  const shown = (input.images ?? []).slice(0, 2);
  for (const img of shown) content.push(await imageForClaude(img.data));
  content.push({ type: "text", text: user });

  let res;
  try {
    ({ message: res } = await callModel({
    agentKey: "content_writer", tier: "main", dataClasses: ["C0", "C1"], untrusted: true,
    logInput: { format: input.format, language: input.language, brief: input.brief, assets: input.assets.length, images: shown.length },
    inlineImageAssetIds: shown.map((i) => i.assetId),
    maxTokens: 3000,
    system: brandSystemPrompt(input.brand, facts),
    tools: [{
      name: "submit_content",
      description: "Отправить готовый контент",
      input_schema: {
        type: "object",
        properties: {
          pillar: { type: "string", enum: ["experience", "education", "community", "offer", "results", "home_tubs"] },
          frames: {
            type: "array",
            items: {
              type: "object",
              properties: {
                template: { type: "string", enum: allowed.map((t) => t.id) },
                assetIndex: { type: ["integer", "null"], description: "номер материала (#) для фото этого кадра или null" },
                fields: { type: "object", additionalProperties: { type: "string" } },
              },
              required: ["template", "fields"],
            },
          },
          caption: { type: "string" },
          hashtags: { type: "array", items: { type: "string" } },
          coverTitle: { type: "string" },
          rationale: { type: "string", description: "одно предложение для владельца: почему такой подход" },
        },
        required: ["pillar", "frames", "caption", "hashtags"],
      },
    }],
    toolChoice: { type: "tool", name: "submit_content" },
    messages: [{ role: "user", content }],
    }));
  } catch (e) {
    // No key / pause / budget: the no-AI draft («заготовка без ИИ», SPEC §7).
    if (e instanceof AiUnavailable) {
      return { ...fallbackGenerated(input.format, input.assets, input.brief, input.brand.ctas[input.language], input.brand.name, input.language), rationale: `Заготовка без ИИ: ${e.message}` };
    }
    throw e;
  }
  const block = res.content.find((b) => b.type === "tool_use");
  if (!block || !("input" in block)) throw new Error("AI не вернул контент");
  const parsed = GeneratedSchema.parse(block.input);
  const out = validateGenerated(parsed, input.format, input.assets);
  // Owner rule: no Russian word in a Latvian / English text. One redo that names the words; if they are still there the post is NOT written
  // (a visible failure with the words, «Повторить» tries again) — never a finished-looking post with a leak.
  const leak = languageLeak(input.language, postTexts(out));
  if (leak) {
    if (input.langRedo) throw new Error(`Не удалось написать текст без смешения языков: ${leak}. Нажмите «Повторить».`);
    return generatePost({ ...input, langRedo: true, previous: { frames: out.frames as never, caption: out.caption }, instruction: `${input.instruction ? `${input.instruction}. ` : ""}Перепиши ВЕСЬ текст целиком на ${LANG_NAME[input.language]} языке: ${leak}. Ни одного слова на другом языке.` });
  }
  // One rule for every text path (content/health-claims.ts): a Polar health / pressure claim or a HomeStory «любое пятно» gets ONE redo
  // with the exact fragment named; if it is still there, the post is written but the person sees why it needs a hand.
  const hit = claimHitIn(business, [out.caption, out.coverTitle, ...out.frames.flatMap((f) => Object.values(f.fields))]);
  if (hit && !input.claimRedo) {
    return generatePost({ ...input, claimRedo: true, previous: { frames: out.frames as never, caption: out.caption }, instruction: `${input.instruction ? `${input.instruction}. ` : ""}Убери обещание, которое бренд не даёт: «${hit}». Перепиши эти места про ощущения, ритуал, атмосферу.` });
  }
  return hit ? { ...out, rationale: `Проверьте текст: осталась формулировка «${hit}», которую бренд не использует.` } : out;
}

/** Drop unknown templates, fix asset indexes, enforce photo requirements. */
export function validateGenerated(g: Generated, format: GenerateInput["format"], assets: GenerateInput["assets"]): Generated {
  const allowed = new Set(templatesFor(format).map((t) => t.id));
  const images = assets.filter((a) => a.kind === "image" || (format === "reel" && a.kind === "video")).map((a) => a.index);
  const frames = g.frames
    .filter((f) => allowed.has(f.template))
    .map((f) => {
      const t = templateById[f.template];
      let idx = f.assetIndex ?? null;
      if (idx !== null && !images.includes(idx)) idx = null;
      if (t.photo === "none") idx = null;
      if (t.photo === "required" && idx === null) idx = images[0] ?? null;
      // no photo at all (a photo that does not fit the topic is no longer forced in): a photo template becomes its typographic twin, not an error
      if (t.photo === "required" && idx === null) {
        const text = Object.values(f.fields).find((v) => v.trim()) ?? "";
        if (f.template === "post_photo_title") return { ...f, template: "post_quote", assetIndex: null, fields: { quote: text.slice(0, 170) } };
        if (f.template === "story_photo_title") return { ...f, template: "story_question", assetIndex: null, fields: { question: text.slice(0, 90), ...(f.fields.cta ? { hint: f.fields.cta.slice(0, 60) } : {}) } };
      }
      return { ...f, assetIndex: idx };
    })
    .filter((f) => !(templateById[f.template].photo === "required" && f.assetIndex === null));
  // a Reels with no video yet: the texts are still worth keeping; the post says «нет видео» (posts.ts NO_REEL_VIDEO), never a render error
  const noReelVideo = format === "reel" && !assets.some((a) => a.kind === "video");
  if (!frames.length && !noReelVideo) throw new Error("AI вернул кадры, которые нельзя отрендерить");
  const hashtags = [...new Set(g.hashtags.map((h) => (h.startsWith("#") ? h : `#${h}`).replace(/\s+/g, "")))].slice(0, 5);
  // a story has no caption and no hashtags (the writer used to leave a note for the owner there: it surfaced as the post's name on cards)
  if (format === "story") return { ...g, frames, hashtags: [], caption: "" };
  return { ...g, frames, hashtags, caption: g.caption.slice(0, 2100) };
}

// ------------------------------------------------------------- reports

export async function summarizeWeek(metrics: Record<string, unknown>, brandName: string) {
  const { message: res } = await callModel({
    agentKey: "weekly_report", tier: "main", dataClasses: ["C1"], logInput: { metrics },
    maxTokens: 900,
    system: `Ты маркетинг-аналитик ${brandName}. Пиши по-русски, коротко, для владельца в Telegram. Без воды и без выдуманных цифр — только из данных.`,
    messages: [{
      role: "user",
      content: `Данные за неделю и прошлую неделю (JSON):\n${JSON.stringify(metrics)}\n\nСделай отчёт: 1) 3–5 главных цифр с изменением, 2) что сработало/не сработало в контенте и рекламе, 3) 3 конкретных действия на неделю, 4) одна гипотеза для лаборатории в формате «Если…, то…, метрика…». До 1200 знаков.`,
    }],
  });
  return res.content.map((b) => (b.type === "text" ? b.text : "")).join("").trim();
}

/**
 * No-AI fallback: sensible default frames from the brief, so the system still
 * works (manual editing in the studio) when no API key is configured.
 */
export function fallbackGenerated(format: GenerateInput["format"], assets: GenerateInput["assets"], briefIn: string, cta: string, brandName?: string, language?: Lang): Generated {
  // the owner's brief is Russian: it never becomes visible text of a Latvian / English post (title, quote, caption) — language-guard.ts
  const brief = language && cyrillicWords(language, [briefIn]).length ? "" : briefIn;
  const imgs = assets.filter((a) => a.kind === "image").map((a) => a.index);
  const vids = assets.filter((a) => a.kind === "video").map((a) => a.index);
  // Without a brand name the old callers meant Polar (the only brand of wave 0–2).
  const name = (brandName ?? "").trim() || "Polar Recovery Club";
  const polar = businessOfBrand({ name }) === "polar";
  const title = brief.split(/[.\n!?]/)[0]?.trim().slice(0, 44) || name.slice(0, 44);
  let frames: Generated["frames"];
  if (format === "story") {
    frames = imgs.length
      ? imgs.slice(0, 5).map((i, k) => ({ template: "story_photo_title", assetIndex: i, fields: { title, cta: k === imgs.length - 1 ? cta : "" } }))
      : polar ? [{ template: "story_offer", assetIndex: null, fields: { big: "+4°C", title, cta } }] : [{ template: "story_question", assetIndex: null, fields: { question: title, hint: cta.slice(0, 60) } }];
  } else if (format === "post") {
    frames = [imgs.length ? { template: "post_photo_title", assetIndex: imgs[0], fields: { title } } : { template: "post_quote", assetIndex: null, fields: { quote: brief.slice(0, 160) || title } }];
  } else if (format === "carousel") {
    frames = [
      { template: "slide_cover", assetIndex: imgs[0] ?? null, fields: { title } },
      ...imgs.slice(1, 7).map((i) => ({ template: "slide_point", assetIndex: i, fields: { title: "", body: "" } })),
      { template: "slide_cta", assetIndex: null, fields: { title: "", cta } },
    ];
  } else {
    frames = [
      { template: "reel_cover", assetIndex: vids[0] ?? null, fields: { title } },
    ];
  }
  return validateGenerated({ pillar: "experience", frames, caption: brief, hashtags: [], coverTitle: title }, format, assets);
}
