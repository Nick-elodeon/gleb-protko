/**
 * The home composer («Сегодня»), ported from Social Assist (workspace-readiness.tsx, create-prompt.tsx, idea-chips.tsx,
 * lib/compose-brief.ts, lib/carousel-handoff.ts, lib/submit-shortcut.ts, lib/idea-starters.ts, lib/create-prompt-copy.ts).
 * Pure: no DB, no network. The brief lines are content (they go to the writer), so they follow the CONTENT language of the
 * request (lv by default, one language per request) and not the interface language: a Latvian carousel never gets a Russian line.
 */
import type { KeyboardEvent } from "react";

export type ContentLang = "lv" | "ru" | "en";
export type HomeMode = "carousel" | "plan";

/** SA `HOME_MODE_KEY`, `PLAN_GOAL_MIN`; the plan goal ceiling is the panel's plan API limit (400), SA allows 1200. */
export const HOME_MODE_KEY = "gp-home-compose-mode";
export const HOME_DRAFT_KEY = "gp-home-brief";
/** The unsent draft is kept per business: switching the business never carries a prompt, trend or query of the other one. */
export const homeDraftKey = (business: string) => `${HOME_DRAFT_KEY}:${business}`;
export type HomeDraft = { business: string; text: string; preset: string; occasionId: string | null; query: string | null; trend: { id: string; kind: string; title: string } | null };
/** A stored draft, only when it belongs to this business (an old or foreign draft gives an empty one). */
export function readHomeDraft(raw: string | null, business: string): HomeDraft {
  const empty: HomeDraft = { business, text: "", preset: "auto", occasionId: null, query: null, trend: null };
  let d: Record<string, unknown> | null = null;
  try { d = raw ? JSON.parse(raw) as Record<string, unknown> : null; } catch { d = null; }
  if (!d || d.business !== business) return empty;
  const tr = d.trend as HomeDraft["trend"] | undefined;
  return {
    business, text: typeof d.text === "string" ? d.text.slice(0, BRIEF_MAX) : "", preset: typeof d.preset === "string" ? d.preset : "auto",
    occasionId: typeof d.occasionId === "string" ? d.occasionId : null, query: typeof d.query === "string" ? d.query : null,
    trend: tr && typeof tr === "object" && typeof tr.title === "string" && typeof tr.id === "string" ? tr : null,
  };
}
export const PLAN_GOAL_MIN = 10;
export const PLAN_GOAL_MAX = 400;
/** SA: 6000 characters; the panel carousel API takes 4000. */
export const BRIEF_MAX = 4000;
/** SA `PHOTO_LIMIT`, `PHOTO_TYPES`, `PHOTO_MAX_BYTES` (quickstart-attachments.ts). */
export const PHOTO_LIMIT = 4;
export const PHOTO_TYPES = ["image/jpeg", "image/png", "image/webp"];
export const PHOTO_MAX_BYTES = 15 * 1024 * 1024;
export const isPhoto = (f: { type: string; size: number }) => PHOTO_TYPES.includes(f.type) && f.size > 0 && f.size <= PHOTO_MAX_BYTES;

/** SA `isSubmitShortcut`: Ctrl/⌘+Enter (not during IME composition, not a key repeat). */
export function isSubmitShortcut(e: Pick<KeyboardEvent<HTMLElement>, "key" | "metaKey" | "ctrlKey" | "repeat"> & { nativeEvent?: { isComposing?: boolean } }): boolean {
  return e.key === "Enter" && (e.metaKey || e.ctrlKey) && !e.nativeEvent?.isComposing && !e.repeat;
}
/** SA `submitFormOnShortcut`: the textarea submits its form through the normal submit path. */
export function submitFormOnShortcut(e: KeyboardEvent<HTMLTextAreaElement>): void {
  if (!isSubmitShortcut(e)) return;
  e.preventDefault();
  e.currentTarget.form?.requestSubmit();
}

/** SA `composeBrief`: occasion and trend lines first, the person's own words last. */
export function composeBrief(parts: { occasion?: string; trend?: string; text: string }): string {
  return [parts.occasion, parts.trend].filter((l): l is string => Boolean(l?.trim())).map((l) => l.trim()).concat(parts.text.trim() ? [parts.text.trim()] : []).join("\n");
}

/** SA: briefs longer than 200 characters travel through sessionStorage (a long Cyrillic URL is rejected by common servers). */
export const BRIEF_URL_MAX = 200;
const BRIEF_REF = /^[a-z0-9-]{8,64}$/u;
export const briefHandoffKey = (ref: string) => `gp-brief-handoff:${ref}`;
export function stashBrief(storage: Pick<Storage, "setItem">, text: string): string | null {
  try { const ref = crypto.randomUUID(); storage.setItem(briefHandoffKey(ref), text); return ref; } catch { return null; }
}
export function readStashedBrief(storage: Pick<Storage, "getItem">, ref: string | null | undefined): string {
  if (!ref || !BRIEF_REF.test(ref)) return "";
  try { return storage.getItem(briefHandoffKey(ref)) ?? ""; } catch { return ""; }
}
/** SA `shouldAutostart`: only a brief long enough to create from; otherwise the studio stays open and waits. */
export function shouldAutostart(i: { request: string; aiReady: boolean }): boolean {
  const n = i.request.trim().length;
  return i.aiReady && n >= 12 && n <= BRIEF_MAX;
}

/** Studio link of a carousel request (SA `/create/carousel?brief|briefRef&brand&language&preset&autostart=1&from=`). */
export function studioHref(i: { business: string; language: ContentLang; brief: string; briefRef?: string | null; preset?: string | null; design?: string | null; assets?: string[]; from?: string[]; autostart?: boolean; /** one id per request (server idempotency) */ launch?: string | null }): string {
  const q = new URLSearchParams({ format: "carousel", biz: i.business, lang: i.language });
  if (i.briefRef) q.set("briefRef", i.briefRef); else q.set("brief", i.brief);
  if (i.preset && i.preset !== "auto") q.set("preset", i.preset);
  if (i.design && i.design !== "auto") q.set("design", i.design);
  if (i.assets?.length) q.set("assets", i.assets.join(","));
  if (i.from?.length) q.set("from", i.from.join(","));
  if (i.autostart) q.set("autostart", "1");
  if (i.launch) q.set("launch", i.launch);
  return `/content/studio?${q}`;
}
/**
 * Plan link (SA `/create/plan?goal&brand&language`): the plan screen opens «Собрать неделю» filled in; it starts only after confirmation.
 * MERGE NOTE (off-ui-plan moves the dialog to `/content/plan/studio`): keep this address and let `/content/plan?build=1…` redirect to
 * `/content/plan/studio?goal&biz&lang`, and let PlanStudio take those three as its initial goal, business and language.
 */
export function planHref(i: { business: string; language: ContentLang; goal: string }): string {
  return `/content/plan?${new URLSearchParams({ build: "1", biz: i.business, lang: i.language, goal: i.goal.trim() })}`;
}

// ------------------------------------------------------------------ starter ideas (SA idea-starters.ts, BUSINESS)

type Starter = { label: string; text: string };
const STARTERS: Record<ContentLang, Starter[]> = {
  ru: [
    { label: "3 причины выбрать {brand}", text: "Карусель «3 причины выбрать {brand}»: по одной причине на слайд, коротко и по делу, в конце — призыв написать нам." },
    { label: "Частые вопросы клиентов", text: "Карусель с ответами на частые вопросы клиентов {brand}: вопрос в заголовке слайда, короткий ответ ниже." },
    { label: "Как выбрать: сравнение", text: "Карусель «Как выбрать»: сравни два наших товара (ссылки ниже) и подскажи, кому подходит каждый." },
    { label: "Закулисье", text: "Карусель «Как это делается в {brand}»: покажи процесс шаг за шагом, без лишних обещаний." },
    { label: "Подборка товаров", text: "Подборка товаров {brand} на эту неделю: по одному товару на слайд (ссылки ниже), с понятной пользой для покупателя." },
  ],
  en: [
    { label: "3 reasons to choose {brand}", text: "Carousel \"3 reasons to choose {brand}\": one reason per slide, short and concrete, ending with a call to message us." },
    { label: "Customer FAQ", text: "Carousel answering frequent customer questions about {brand}: the question as the slide title, a short answer below." },
    { label: "How to choose", text: "Carousel \"How to choose\": compare two of our products (links below) and explain who each one suits." },
    { label: "Behind the scenes", text: "Carousel \"How it is made at {brand}\": show the process step by step, without overpromising." },
    { label: "Product picks", text: "This week's {brand} product picks: one product per slide (links below), with a clear benefit for the buyer." },
  ],
  lv: [
    { label: "3 iemesli izvēlēties {brand}", text: "Karuselis \"3 iemesli izvēlēties {brand}\": viens iemesls katrā slaidā, īsi un konkrēti, beigās aicinājums mums uzrakstīt." },
    { label: "Biežākie jautājumi", text: "Karuselis ar atbildēm uz klientu biežākajiem jautājumiem par {brand}: jautājums slaida virsrakstā, īsa atbilde zemāk." },
    { label: "Kā izvēlēties", text: "Karuselis \"Kā izvēlēties\": salīdzini divus mūsu produktus (saites zemāk) un paskaidro, kam katrs der." },
    { label: "Aizkulises", text: "Karuselis \"Kā to dara {brand}\": parādi procesu soli pa solim, bez pārspīlētiem solījumiem." },
    { label: "Produktu izlase", text: "{brand} šīs nedēļas produktu izlase: viens produkts katrā slaidā (saites zemāk), ar skaidru labumu pircējam." },
  ],
};
/** Chip labels in the interface language, the text in the content language (same order, same five ideas as SA). */
export function ideaStarters(ui: "ru" | "lv", content: ContentLang, brand: string): Starter[] {
  const labels = STARTERS[ui], texts = STARTERS[content];
  return texts.map((s, i) => ({ label: labels[i]!.label.replaceAll("{brand}", brand), text: s.text.replaceAll("{brand}", brand) }));
}

// ------------------------------------------------------------------ add-on lines (SA create-prompt-copy.ts: trendStarter*, queryStarter)

const LINES: Record<ContentLang, { trend: string; video: string; manual: string; competitor: string; query: string; format: Record<string, string> }> = {
  ru: {
    trend: "Карусель по теме «{t}»: как эта тема связана с нашим брендом и чем полезна клиенту. Только проверенные факты. Угол: ",
    video: "Идея по видео, которое быстро набирает просмотры: «{t}» ({u}). Как связать эту тему с нашим брендом и чем это полезно клиенту. Только проверенные факты. Угол: ",
    manual: "Тренд недели ({k}): «{t}». Как использовать его для нашего бренда без натяжки. Только проверенные факты. Угол: ",
    competitor: "Идея по мотивам поста @{a}, который сейчас набирает больше обычного: «{t}» ({u}). Не копировать текст и картинки: свой угол для нашего бренда, только наши проверенные факты. Угол: ",
    query: "Карусель по запросу «{t}»: ответ на вопрос покупателя, польза и следующий шаг. Только проверенные факты. Угол: ",
    format: { carousel: "карусель", video: "видео/Reels", image: "фото", sound: "звук", hashtag: "хэштег", topic: "тема" },
  },
  en: {
    trend: "A carousel on “{t}”: how this topic ties to our brand and helps the customer. Verified facts only. Angle: ",
    video: "An idea from a video that is gaining views fast: “{t}” ({u}). How this topic ties to our brand and helps the customer. Verified facts only. Angle: ",
    manual: "Trend of the week ({k}): “{t}”. How to use it for our brand without forcing it. Verified facts only. Angle: ",
    competitor: "An idea inspired by a post from @{a} that is doing better than usual: “{t}” ({u}). Do not copy its text or images: our own angle for our brand, our verified facts only. Angle: ",
    query: "A carousel on the query “{t}”: answer the buyer’s question, show the benefit and the next step. Verified facts only. Angle: ",
    format: { carousel: "carousel", video: "video/Reels", image: "photo", sound: "sound", hashtag: "hashtag", topic: "topic" },
  },
  lv: {
    trend: "Karuselis par tēmu “{t}”: kā tā saistīta ar mūsu zīmolu un ko dod klientam. Tikai pārbaudīti fakti. Pieeja: ",
    video: "Ideja pēc video, kas ātri gūst skatījumus: “{t}” ({u}). Kā saistīt šo tēmu ar mūsu zīmolu un ko tas dod klientam. Tikai pārbaudīti fakti. Pieeja: ",
    manual: "Nedēļas tendence ({k}): “{t}”. Kā to izmantot mūsu zīmolam bez piespiešanas. Tikai pārbaudīti fakti. Pieeja: ",
    competitor: "Ideja pēc @{a} ieraksta, kas šobrīd gūst vairāk nekā parasti: “{t}” ({u}). Nekopēt tekstu un attēlus: sava pieeja mūsu zīmolam, tikai mūsu pārbaudīti fakti. Pieeja: ",
    query: "Karuselis par pieprasījumu “{t}”: atbilde pircēja jautājumam, ieguvums un nākamais solis. Tikai pārbaudīti fakti. Pieeja: ",
    format: { carousel: "karuselis", video: "video/Reels", image: "foto", sound: "skaņa", hashtag: "tēmturis", topic: "tēma" },
  },
};

/** A trend picked in «Тренд» / «Ниша»: a search/niche card, a fast-growing video, an owner's manual trend of the week, a competitor post. */
export type TrendPick = { id: string; kind: "card" | "video" | "manual" | "competitor"; title: string; url?: string | null; format?: string | null; author?: string | null };
/** SA `trendStarter`: the starter line a trend adds to the request. Competitor and video ideas are a starting point, never a copy. */
export function trendStarter(lang: ContentLang, p: TrendPick): string {
  const L = LINES[lang];
  if (p.kind === "competitor" && p.author) return L.competitor.replace("{a}", p.author).replace("{t}", p.title).replace("{u}", p.url ?? "");
  if (p.kind === "video") return L.video.replace("{t}", p.title).replace("{u}", p.url ?? "");
  if (p.kind === "manual") return L.manual.replace("{t}", p.title).replace("{k}", L.format[p.format ?? "topic"] ?? L.format.topic!);
  return L.trend.replace("{t}", p.title);
}
/** SA `queryStarter`: a carousel on what people search for with the brand's words. */
export const queryStarter = (lang: ContentLang, query: string) => LINES[lang].query.replace("{t}", query);

/** The whole carousel brief of the home composer (SA create-prompt `submit`). */
export function homeBrief(i: { lang: ContentLang; text: string; occasionStarter?: string | null; trend?: TrendPick | null; query?: string | null }): string {
  const trend = [i.trend ? trendStarter(i.lang, i.trend) : "", i.query ? queryStarter(i.lang, i.query) : ""].filter(Boolean).join("\n");
  return composeBrief({ occasion: i.occasionStarter ?? undefined, trend: trend || undefined, text: i.text });
}

/** SA `from`: where the request came from (style | occasion | trend | niche | best), stored as the post's origin. */
export function launchOrigin(i: { preset?: string | null; occasion?: boolean; trend?: TrendPick | null; trendFromNiche?: boolean; query?: string | null; best?: boolean }): string[] {
  return [i.preset && i.preset !== "auto" && "style", i.occasion && "occasion", i.trend && (i.trendFromNiche ? "niche" : "trend"), i.query && "niche", i.best && "best"]
    .filter((x): x is string => Boolean(x)).filter((x, n, all) => all.indexOf(x) === n);
}
