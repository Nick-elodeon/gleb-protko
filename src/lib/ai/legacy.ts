/**
 * Wave 0–2 AI functions moved from `src/lib/ai.ts` (3A). Prompts, schemas and return values are unchanged; the calls
 * now go through the gateway (policy, budget, `ai_runs`). When the gateway refuses (no key, pause, budget) the
 * functions degrade the way the callers already handle a missing key: empty description, the no-AI draft, an error
 * for the weekly report (the caller prints «AI-разбор недоступен: …»).
 */
import sharp from "sharp";
import { z } from "zod";
import { templatesFor, templateById } from "@/templates";
import type { Brand, Lang } from "../db/schema";
import type { AiContentBlockParam } from "./client";
import { callModel, AiUnavailable } from "./gateway";
import { wrapUntrusted } from "./untrusted";
import { aiGateForAsset } from "../pool/gate";

/** Legacy callers as agents (for «ИИ и бюджет»; they are not run through runAgent). */
export const LEGACY_AGENTS = [
  { key: "describe_image", title: "Описание фото", purpose: "Описывает загруженное фото и ставит теги для контент-менеджера.", model: "fast" as const },
  { key: "content_writer", title: "Тексты постов", purpose: "Пишет кадры и подпись поста по брифу и материалам (уходит на согласование).", model: "main" as const },
  { key: "weekly_report", title: "Недельный отчёт", purpose: "Короткий разбор недели по цифрам для владельца.", model: "main" as const },
  { key: "assistant", title: "Джарвис", purpose: "Команды текстом и голосом: цифры, планы, создание контента на согласование.", model: "main" as const },
  { key: "video_claude_montage", title: "Автомонтаж ролика (Claude)", purpose: "По стоп-кадрам и расшифровке речи монтирует ролик: склейки, титры и свои анимации кодом под смысл ролика.", model: "main" as const },
];

const LANG_NAME: Record<Lang, string> = { lv: "латышском", ru: "русском", en: "английском" };

export function brandSystemPrompt(brand: Pick<Brand, "name" | "handle" | "address" | "bookingUrl" | "tone" | "forbiddenClaims" | "ctas"> & { kitAssets?: Record<string, unknown> }) {
  // «Правки для ИИ» of the owner (brand kit): standing corrections for every generated text.
  const notes = typeof brand.kitAssets?.aiNotes === "string" ? brand.kitAssets.aiNotes.trim().slice(0, 2000) : "";
  return [
    `Ты — контент-ассистент студии восстановления ${brand.name} (${brand.handle}), ${brand.address}, недалеко от Риги.`,
    "Что есть в клубе: купели с холодной водой (+4 °C и +7 °C), сауна, дыхательные практики с тренером, чай после сессии; клуб также продаёт и устанавливает домашние купели (home tubs).",
    `Запись: ${brand.bookingUrl}. Ссылки в сторис через API добавить нельзя — в тексте пиши «запись по ссылке в профиле».`,
    `Тон: ${brand.tone}`,
    `Запреты: ${brand.forbiddenClaims}`,
    ...(notes ? [`Правки владельца (соблюдай всегда): ${notes}`] : []),
    "Латышский пиши грамотно, с диакритикой (ā, č, ē, ģ, ī, ķ, ļ, ņ, š, ū, ž). Не смешивай языки в одном тексте.",
    "Никогда не выдумывай факты, цены, скидки, даты и отзывы, которых нет в брифе. Если для оффера нет данных — делай не оффер, а атмосферный/образовательный контент.",
  ].join("\n");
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
  brand: Parameters<typeof brandSystemPrompt>[0] & { hashtags: string[] };
  /** For "rewrite": previous output + what to change. */
  previous?: { frames: unknown; caption: string } | null;
  instruction?: string | null;
  /** Up to 2 images to show the model directly (first frames). M0-1: each names its asset; the gateway checks the class. */
  images?: { assetId: string; data: Buffer }[];
};

function formatRules(format: GenerateInput["format"], assetCount: number) {
  switch (format) {
    case "story":
      return `Сделай серию из 1–${Math.max(1, Math.min(5, assetCount || 3))} сторис-кадров (по одному кадру на фото, плюс можно 1 кадр без фото: story_offer/story_question/story_fact). ` +
        "Подпись (caption) для сторис короткая — она не публикуется, служит заметкой. Последний кадр — призыв.";
    case "post":
      return "Сделай ровно 1 кадр поста (шаблон post_*) и полноценную подпись: хук в первой строке, 3–6 коротких абзацев, призыв в конце.";
    case "carousel":
      return "Сделай карусель из 4–8 слайдов: первый slide_cover, затем slide_point (по одной мысли на слайд), последний slide_cta. Подпись — развёрнутая, с хуком и призывом сохранить/записаться.";
    case "reel":
      return "Сделай 2 кадра: reel_cover (заголовок обложки ≤40 знаков, assetIndex = видео) и reel_endcard. Подпись — короткая, с хуком и призывом. coverTitle = заголовок обложки.";
  }
}

export async function generatePost(input: GenerateInput): Promise<Generated> {
  const allowed = templatesFor(input.format);
  const catalog = allowed.map((t) => ({
    id: t.id, title: t.title, about: t.description, photo: t.photo,
    fields: t.fields.map((f) => `${f.key} (≤${f.max}${f.required ? ", обязательно" : ""}${f.multiline ? ", пункты с новой строки" : ""})`),
  }));
  const assetsText = input.assets.length
    ? input.assets.map((a) => `#${a.index} ${a.kind}: ${a.description ?? "без описания"}${a.transcript ? ` | речь: «${a.transcript.slice(0, 600)}»` : ""}`).join("\n")
    : "Материалов нет — используй шаблоны без фото.";
  // S8 (03-spec §8): descriptions and speech of the materials may be forwarded third-party text («#материал …», a forwarded post): it goes to the model
  // only inside <untrusted>, as data, and the call is an `untrusted` one (the only tool is the forced output tool).
  const materialsBlock = input.assets.length ? wrapUntrusted([{ source: "материалы владельца (описания и речь)", text: assetsText }]) : assetsText;

  const user = [
    `Формат: ${input.format}. Язык: пиши на ${LANG_NAME[input.language]} языке.`,
    formatRules(input.format, input.assets.filter((a) => a.kind === "image").length),
    `Бриф от владельца: ${input.brief || "(пусто — придумай уместный контент по материалам)"}`,
    `Материалы:\n${materialsBlock}`,
    `Доступные шаблоны (используй только их, соблюдай лимиты знаков — это жёсткие ограничения макета):\n${JSON.stringify(catalog, null, 1)}`,
    `Призыв по умолчанию: «${input.brand.ctas[input.language]}». Базовые хэштеги бренда: ${input.brand.hashtags.join(" ")}. Всего хэштегов 5–10.`,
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
    system: brandSystemPrompt(input.brand),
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
      return { ...fallbackGenerated(input.format, input.assets, input.brief, input.brand.ctas[input.language]), rationale: `Заготовка без ИИ: ${e.message}` };
    }
    throw e;
  }
  const block = res.content.find((b) => b.type === "tool_use");
  if (!block || !("input" in block)) throw new Error("AI не вернул контент");
  const parsed = GeneratedSchema.parse(block.input);
  return validateGenerated(parsed, input.format, input.assets);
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
      return { ...f, assetIndex: idx };
    })
    .filter((f) => !(templateById[f.template].photo === "required" && f.assetIndex === null));
  if (!frames.length) throw new Error("AI вернул кадры, которые нельзя отрендерить");
  const hashtags = [...new Set(g.hashtags.map((h) => (h.startsWith("#") ? h : `#${h}`).replace(/\s+/g, "")))].slice(0, 10);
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
export function fallbackGenerated(format: GenerateInput["format"], assets: GenerateInput["assets"], brief: string, cta: string): Generated {
  const imgs = assets.filter((a) => a.kind === "image").map((a) => a.index);
  const vids = assets.filter((a) => a.kind === "video").map((a) => a.index);
  const title = brief.split(/[.\n!?]/)[0]?.trim().slice(0, 44) || "Polar Recovery Club";
  let frames: Generated["frames"];
  if (format === "story") {
    frames = imgs.length
      ? imgs.slice(0, 5).map((i, k) => ({ template: "story_photo_title", assetIndex: i, fields: { title, cta: k === imgs.length - 1 ? cta : "" } }))
      : [{ template: "story_offer", assetIndex: null, fields: { big: "+4°C", title, cta } }];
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
      { template: "reel_endcard", assetIndex: null, fields: { title: "Polar Recovery Club", cta } },
    ];
  }
  return validateGenerated({ pillar: "experience", frames, caption: brief, hashtags: [], coverTitle: title }, format, assets);
}
